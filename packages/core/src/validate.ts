import { parse as jsoncParse, type Node, type ParseError, parseTree } from "jsonc-parser";
import { checkFloors, checkParams } from "./floors.ts";
import { checkGraph } from "./graph.ts";
import { locate, type Position, positionAt } from "./locate.ts";
import type { FlowGraph, Issue, SourceAdapter, ValidationContext } from "./model.ts";
import { parseVersion, U32_MAX } from "./semver.ts";
import { checkEngine, checkVersion, parseEngineRequirement } from "./versioning.ts";

export type LocatedIssue = Issue & Partial<Position>;

export interface Validation<Doc> {
  doc: Doc | null;
  graph: FlowGraph | null;
  issues: LocatedIssue[];
}

/** JSON text with keys sorted, for comparing documents. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function place(text: string, issue: Issue): LocatedIssue {
  try {
    if (issue.offset !== undefined) return { ...issue, ...positionAt(text, issue.offset) };
    if (issue.pointer !== undefined) return { ...issue, ...locate(text, issue.pointer) };
  } catch {
    // no position for this one
  }
  return issue;
}

const RANK = { error: 0, warning: 1, info: 2 } as const;

/** Every check for one definition: the source's own, then the shared ones. Never throws. */
export function validateText<Doc>(
  adapter: SourceAdapter<Doc>,
  text: string,
  ctx: ValidationContext,
): Validation<Doc> {
  const parsed = adapter.parse(text);
  if (parsed.doc === null) {
    return { doc: null, graph: null, issues: parsed.issues.map((i) => place(text, i)) };
  }
  const doc = parsed.doc;
  const graph = adapter.toGraph(doc, ctx.catalog);
  const gate = engineGate(graph, ctx);
  if (gate?.stop) return { doc, graph, issues: [place(text, gate.issue)] };
  const issues: Issue[] = [
    ...parsed.issues,
    ...adapter.validateSource(doc, ctx),
    ...checkGraph(graph, ctx),
    ...checkFloors(graph, ctx.catalog),
    ...checkParams(graph, ctx.catalog),
    ...checkEngine(graph, ctx.catalog),
    ...(gate ? [gate.issue] : []),
    ...versionRange(graph),
  ];
  if (ctx.shipped !== undefined) {
    const shipped = adapter.parse(ctx.shipped);
    if (shipped.doc !== null && adapter.checkVersion) {
      issues.push(...adapter.checkVersion(doc, shipped.doc, ctx));
    } else if (shipped.doc !== null) {
      issues.push(
        ...checkVersion(
          { graph, canonical: stableStringify(adapter.canonical(doc)) },
          {
            graph: adapter.toGraph(shipped.doc, ctx.catalog),
            canonical: stableStringify(adapter.canonical(shipped.doc)),
          },
          ctx.catalog,
        ),
      );
    }
  }
  const located = issues.map((i) => place(text, i));
  located.sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.line ?? 0) - (b.line ?? 0));
  return { doc, graph, issues: located };
}

/** Parses JSON text, reporting where it stops making sense and any repeated key. Offsets are in `text`. */
export function parseJson(text: string): { value: unknown; issues: Issue[] } {
  const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const body = bom ? text.slice(1) : text;
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const errors: ParseError[] = [];
    try {
      jsoncParse(body, errors, { allowTrailingComma: false, disallowComments: true });
    } catch {
      // too deep to read: no position
    }
    const offset = (errors[0]?.offset ?? body.length) + bom;
    return {
      value: undefined,
      issues: [{ code: "parse", severity: "error", message: `not valid JSON: ${msg}`, offset }],
    };
  }
  return { value, issues: duplicateKeys(body, bom) };
}

function duplicateKeys(body: string, shift: number): Issue[] {
  let root: Node | undefined;
  try {
    root = parseTree(body);
  } catch {
    return [];
  }
  const issues: Issue[] = [];
  const stack: Node[] = root ? [root] : [];
  while (stack.length) {
    const node = stack.pop() as Node;
    if (node.type === "object") {
      const seen = new Set<string>();
      for (const prop of node.children ?? []) {
        const key = prop.children?.[0];
        if (key && typeof key.value === "string") {
          if (seen.has(key.value)) {
            issues.push({
              code: "parse",
              severity: "error",
              message: `key "${key.value}" appears twice in one object: only the last one counts`,
              offset: key.offset + shift,
            });
          }
          seen.add(key.value);
        }
      }
    }
    for (const c of node.children ?? []) stack.push(c);
  }
  return issues;
}

/**
 * Like the runtime loaders, which read the version and the engine before anything else: a
 * definition that needs a newer engine than the one checked against is refused with that alone.
 */
function engineGate(
  graph: FlowGraph,
  ctx: ValidationContext,
): { issue: Issue; stop: boolean } | null {
  const written = graph.requires?.engine;
  // The loaders check the version first: a malformed one is reported by the full checks.
  if (written === undefined || !graph.id || !parseVersion(graph.version)) return null;
  const needs = parseEngineRequirement(written);
  if (needs === null) return null;
  const pointer = graph.requires?.pointer ?? "";
  const running = ctx.engine ?? ctx.catalog.engine?.current;
  if (running === undefined) {
    return {
      stop: false,
      issue: {
        code: "needs-newer-engine",
        severity: "warning",
        message: `no running engine is known for this source, so requires.engine ${written} is not checked`,
        pointer,
      },
    };
  }
  if (needs <= running) return null;
  return {
    stop: true,
    issue: {
      code: "needs-newer-engine",
      severity: "error",
      message: `${graph.id} ${graph.version} needs engine >=${needs}; this engine is ${running}`,
      pointer,
    },
  };
}

/** A version shaped like major.minor.patch whose numbers are too large to read. */
function versionRange(graph: FlowGraph): Issue[] {
  if (!/^\d+\.\d+\.\d+$/.test(graph.version) || parseVersion(graph.version)) return [];
  return [
    {
      code: "version-bump",
      severity: "error",
      message: `version ${graph.version} has a number above ${U32_MAX}, which the runtime cannot read`,
      pointer: "/version",
    },
  ];
}
