import {
  parse as jsoncParse,
  type Node,
  type ParseError,
  parseTree,
  printParseErrorCode,
} from "jsonc-parser";
import { TOO_DEEP, tooDeepAt } from "./depth.ts";
import { fieldTitle } from "./field-words.ts";
import { checkFloors, checkParams } from "./floors.ts";
import { checkGraph } from "./graph.ts";
import { locate, type Position, positionAt } from "./locate.ts";
import type { FlowGraph, Issue, SourceAdapter, ValidationContext } from "./model.ts";
import { parseVersion, U32_MAX } from "./semver.ts";
import { canonicalSource } from "./source-text.ts";
import { stableStringify } from "./stable.ts";
import { checkEngine, checkKinds, checkVersion, parseEngineRequirement } from "./versioning.ts";

export type LocatedIssue = Issue & Partial<Position>;

export interface Validation<Doc> {
  doc: Doc | null;
  graph: FlowGraph | null;
  issues: LocatedIssue[];
}

export { stableStringify };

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
  given: ValidationContext,
): Validation<Doc> {
  const satisfies = given.satisfies ?? adapter.versions?.satisfies;
  const ctx: ValidationContext = satisfies ? { ...given, satisfies } : given;
  const parsed = adapter.parse(text);
  if (parsed.doc === null) {
    return { doc: null, graph: null, issues: parsed.issues.map((i) => place(text, i)) };
  }
  const doc = parsed.doc;
  const graph = adapter.toGraph(doc, ctx.catalog);
  const readable = adapter.readsVersion ?? ((v: string) => parseVersion(v) !== null);
  const gate = engineGate(graph, ctx, readable);
  if (gate?.stop && !ctx.pastEngine) return { doc, graph, issues: [place(text, gate.issue)] };
  const issues: Issue[] = [
    ...parsed.issues,
    ...adapter.validateSource(doc, ctx),
    ...checkGraph(graph, ctx),
    ...checkFloors(graph, ctx.catalog),
    ...checkParams(graph, ctx.catalog),
    ...(adapter.checksRequires ? checkKinds(graph, ctx.catalog) : checkEngine(graph, ctx.catalog)),
    ...(gate ? [gate.issue] : []),
    // A source that reads versions its own way reports the ones it cannot read itself.
    ...(adapter.readsVersion ? [] : versionRange(graph)),
  ];
  const shipped = ctx.shipped === undefined ? undefined : adapter.parse(ctx.shipped);
  if (shipped !== undefined) {
    if (shipped.doc !== null && adapter.checkVersion) {
      issues.push(...adapter.checkVersion(doc, shipped.doc, ctx));
    } else if (shipped.doc !== null) {
      issues.push(
        ...checkVersion(
          { graph, canonical: canonicalSource(adapter.canonical(doc)) },
          {
            graph: adapter.toGraph(shipped.doc, ctx.catalog),
            canonical: canonicalSource(adapter.canonical(shipped.doc)),
          },
          ctx.catalog,
          [],
          ctx.measuredFrom,
        ),
      );
    }
  }
  if (ctx.unpublished?.length && adapter.checkDrafts) {
    issues.push(...adapter.checkDrafts(doc, shipped?.doc ?? undefined, ctx));
  }
  const located = issues.map((i) => place(text, i));
  located.sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.line ?? 0) - (b.line ?? 0));
  return { doc, graph, issues: located };
}

/** Parses JSON text, reporting where it stops making sense and any repeated key. Offsets are in `text`. */
export function parseJson(text: string): { value: unknown; issues: Issue[] } {
  const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const body = bom ? text.slice(1) : text;
  const deep = tooDeepAt(body);
  if (deep !== undefined) {
    const issue = { message: `not readable: ${TOO_DEEP}`, offset: deep + bom };
    return { value: undefined, issues: [{ code: "parse", severity: "error", ...issue }] };
  }
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    // The engine's own message may quote the text, and a report may end in a public log.
    const errors: ParseError[] = [];
    try {
      jsoncParse(body, errors, { allowTrailingComma: false, disallowComments: true });
    } catch {
      // too deep to read: no position
    }
    const [first] = errors;
    const kind = first
      ? printParseErrorCode(first.error)
          .replace(/\B[A-Z]/g, " $&")
          .toLowerCase()
      : "it cannot be read";
    const message = `not valid JSON: ${kind}`;
    const offset = (first?.offset ?? body.length) + bom;
    return { value: undefined, issues: [{ code: "parse", severity: "error", message, offset }] };
  }
  return { value, issues: duplicateKeys(body, bom) };
}

const NOT_JSON = /^(?:Can't read .+: )?(line \d+, column \d+ isn't valid JSON)\.?$/;

/** Why a text is not JSON, by where it goes wrong: "line 2, column 3 isn't valid JSON". */
function notJsonAt(text: string, issue: Issue): string {
  const { line, column } = positionAt(text, issue.offset ?? 0);
  return issue.message.startsWith("not valid JSON")
    ? `line ${line}, column ${column} isn't valid JSON`
    : `${issue.message} at line ${line}, column ${column}`;
}

/** The value of a JSON text. An error says what is wrong and where, and nothing of the text. */
export function jsonOf(text: string): unknown {
  const { value, issues } = parseJson(text);
  const [first] = issues;
  if (value === undefined && first) throw new Error(notJsonAt(text, first));
  return value;
}

/** JSON from a file, or why it cannot be read: where it is not JSON, or a key it repeats. */
export function readJson(text: string): { value: unknown } | { error: string } {
  const { value, issues } = parseJson(text);
  const [first] = issues;
  if (!first) return { value };
  return { error: value === undefined ? notJsonAt(text, first) : first.message };
}

/** Where a file is not JSON, from why it cannot be read; undefined when that is not why. */
export const notJsonWhere = (why: string): string | undefined => NOT_JSON.exec(why)?.[1];

/** A file that cannot be read as JSON, in a sentence; undefined when that is not why. */
export const cantRead = (file: string, why: string): string | undefined => {
  const where = notJsonWhere(why);
  return where ? `Can't read ${file}: ${where}.` : undefined;
};

/**
 * A file of a source's folder that cannot be used: an error of every flow, as what was checked is
 * not what the source checks. `copied` says the editor's own copy stands in for it; a file the
 * editor has no copy of is only left out.
 */
export function contractIssue(file: string, folder: string, why: string, copied = true): Issue {
  const read = cantRead(file, why);
  return {
    code: "contract",
    severity: "error",
    message: read
      ? `${read}${copied ? " The editor's own copy is used." : ""}`
      : `${file} in the ${folder} folder cannot be used${copied ? ", so the editor's own copy is used" : ""}: ${why}`,
    pointer: "",
  };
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
              message: `${fieldTitle(key.value)} is written twice in one place: only the last one counts`,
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
  readable: (version: string) => boolean,
): { issue: Issue; stop: boolean } | null {
  const written = graph.requires?.engine;
  // The loaders check the version first: a malformed one is reported by the full checks.
  if (written === undefined || !graph.id || !readable(graph.version)) return null;
  const needs = parseEngineRequirement(written, ctx.catalog.engine);
  if (needs === null) return null;
  const pointer = graph.requires?.pointer ?? "";
  const running = ctx.engine ?? ctx.catalog.engine?.current;
  if (running === undefined) {
    return {
      stop: false,
      issue: {
        code: "needs-newer-engine",
        severity: "warning",
        message: `nobody can say which engine runs this, so whether it has engine ${written} is not checked`,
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
      message: `${graph.id} ${graph.version} needs engine ${needs} or newer, and it is checked for engine ${running}`,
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
      message: `version ${graph.version} has a number above ${U32_MAX}, which is too large to be read`,
      pointer: "/version",
    },
  ];
}
