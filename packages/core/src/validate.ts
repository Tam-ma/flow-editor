import { checkFloors, checkParams } from "./floors.ts";
import { checkGraph } from "./graph.ts";
import { locate, type Position, positionAt } from "./locate.ts";
import type { FlowGraph, Issue, SourceAdapter, ValidationContext } from "./model.ts";
import { checkEngine, checkVersion } from "./versioning.ts";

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
  if (issue.offset !== undefined) return { ...issue, ...positionAt(text, issue.offset) };
  if (issue.pointer !== undefined) return { ...issue, ...locate(text, issue.pointer) };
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
  const issues: Issue[] = [
    ...parsed.issues,
    ...adapter.validateSource(doc, ctx),
    ...checkGraph(graph, ctx),
    ...checkFloors(graph, ctx.catalog),
    ...checkParams(graph, ctx.catalog),
    ...checkEngine(graph, ctx.catalog),
  ];
  if (ctx.shipped !== undefined) {
    const shipped = adapter.parse(ctx.shipped);
    if (shipped.doc !== null) {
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

/** Parses JSON text, reporting where it stops making sense. */
export function parseJson(text: string): { value: unknown; issues: Issue[] } {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  try {
    return { value: JSON.parse(body), issues: [] };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const m = /position (\d+)/.exec(msg);
    const offset = m ? Number(m[1]) : body.length;
    return {
      value: undefined,
      issues: [{ code: "parse", severity: "error", message: `not valid JSON: ${msg}`, offset }],
    };
  }
}
