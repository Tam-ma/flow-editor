import {
  type Issue,
  joinPointer,
  type LocatedIssue,
  locate,
  parseJson,
  positionAt,
  registerPrecompiled,
  type SourceAdapter,
  type ValidationContext,
  validateText,
  writeLike,
} from "@flow-editor/core";
import { checkPack } from "./checks.ts";
import { liteInfo } from "./contract.ts";
import { liteEditor } from "./editor.ts";
import { precompiled } from "./generated/validators.ts";
import { selectWorkflow, toGraph, type WorkflowSelector } from "./graph.ts";
import type { LitePack } from "./types.ts";
import { list, obj, str, workflowsOf } from "./types.ts";
import { checkVersions, packBump, type VersionFinding, workflowBump } from "./versions.ts";

export * from "./contract.ts";
export { liteEditor } from "./editor.ts";
export * from "./edits.ts";
export {
  featuresOf,
  flowId,
  parseFlowId,
  selectWorkflow,
  templateVars,
  type WorkflowSelector,
  workflowIds,
} from "./graph.ts";
export * from "./semver.ts";
export * from "./types.ts";
export * from "./versions.ts";

// The pinned pack schema, compiled ahead of time: the app's CSP forbids compiling code at run
// time. A checkout's schema that differs is compiled on first use where that is allowed (Node).
registerPrecompiled(precompiled);

/** Whether an issue is about workflow `index` or the pack as a whole (not another workflow). */
function concerns(issue: Issue, index: number | undefined): boolean {
  const m = /^\/workflows\/(\d+)(\/|$)/.exec(issue.pointer ?? "");
  return !m || Number(m[1]) === index;
}

/** tamma-brain's version findings as issues: `range-missing` is about a range, the rest versions. */
export function versionIssues(findings: readonly VersionFinding[]): Issue[] {
  return findings.map((f) => ({
    code: f.code === "range-missing" ? "unsatisfied-range" : "version-bump",
    severity: "error",
    message: `${f.code}: ${f.message}${f.workflow ? ` (workflow ${f.workflow})` : ""}`,
    ...(f.pointer !== undefined ? { pointer: f.pointer } : {}),
  }));
}

/**
 * The Lite source, for one workflow of a pack (by id, or by its index in `workflows`). The pack
 * file is the document: every workflow's adapter reads and writes the whole file, and its graph
 * is that workflow, `<pack_id>/<workflow_id>`. Issues about the pack as a whole come with every
 * workflow; {@link validatePack} reports each once.
 */
export function liteAdapter(which: WorkflowSelector): SourceAdapter<LitePack> {
  const index = (doc: LitePack) => selectWorkflow(doc, which)?.index;
  const pick = (doc: LitePack) => selectWorkflow(doc, which)?.w;
  return {
    source: "lite",
    displayName: "Lite",
    parse(text) {
      const { value, issues } = parseJson(text);
      if (value === undefined) return { doc: null, issues };
      if (!obj(value)) {
        return {
          doc: null,
          issues: [
            ...issues,
            {
              code: "parse",
              severity: "error",
              message: "a Lite pack is a JSON object",
              pointer: "",
            },
          ],
        };
      }
      return { doc: value as unknown as LitePack, issues };
    },
    serialize: (doc) => `${JSON.stringify(doc, null, 2)}\n`,
    toGraph: (doc, catalog) => toGraph(doc, which, catalog),
    validateSource(doc, ctx) {
      const at = index(doc);
      return checkPack(doc, ctx).filter((i) => concerns(i, at));
    },
    canonical(doc) {
      const w = pick(doc);
      if (!w) return null;
      const { version: _v, changelog: _c, ...rest } = w;
      return rest;
    },
    checkVersion(doc, shipped, ctx) {
      const at = index(doc);
      return versionIssues(checkVersions(doc, [shipped], ctx.catalog)).filter((i) =>
        concerns(i, at),
      );
    },
    editor: liteEditor(which),
    requiredBump(before, after, catalog) {
      const a = pick(before);
      const b = pick(after);
      if (!b) return { bump: "major", reasons: ["removed"] };
      if (!a) return { bump: "minor", reasons: ["added"] };
      return workflowBump(a, b, catalog);
    },
  };
}

export { packBump };

/** The text to save for `doc`, read from `original`: unchanged bytes when nothing changed. */
export function writePack(original: string, doc: LitePack): string {
  return writeLike(original, doc, liteAdapter(0));
}

export interface PackValidationOptions {
  /**
   * Other versions of the pack, as published (the CLI gives the earlier files of its folder). The
   * version rules run against them; `ctx.shipped`, when given, is taken as the one before.
   */
  history?: readonly unknown[];
}

const RANK = { error: 0, warning: 1, info: 2 } as const;

/**
 * Every check for a whole pack: each workflow's (the shared checks on its graph, and the Lite
 * source's), the pack's own once, and the version rules against `history` (or `ctx.shipped`).
 */
export function validatePack(
  text: string,
  ctx: ValidationContext,
  options: PackValidationOptions = {},
): LocatedIssue[] {
  const adapter0 = liteAdapter(0);
  const parsed = adapter0.parse(text);
  const place = (i: Issue): LocatedIssue => {
    try {
      if (i.offset !== undefined) return { ...i, ...positionAt(text, i.offset) };
      if (i.pointer !== undefined) return { ...i, ...locate(text, i.pointer) };
    } catch {
      // no position for this one
    }
    return i;
  };
  if (parsed.doc === null) return parsed.issues.map(place);
  const doc = parsed.doc;
  const { shipped, ...rest } = ctx;
  const issues: LocatedIssue[] = [];
  const workflows = workflowsOf(doc);
  if (workflows.length === 0) {
    issues.push(...[...parsed.issues, ...checkPack(doc, rest)].map(place));
  }
  for (const { index } of workflows) {
    issues.push(...validateText(liteAdapter(index), text, rest).issues);
  }
  const history = options.history ?? (shipped !== undefined ? [adapter0.parse(shipped).doc] : []);
  if (history.length) {
    issues.push(
      ...versionIssues(checkVersions(doc, history.filter(Boolean), ctx.catalog)).map(place),
    );
  }
  const seen = new Set<string>();
  const once = issues.filter((i) => {
    const key = `${i.code}\u0000${i.severity}\u0000${i.pointer ?? i.offset ?? ""}\u0000${i.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  once.sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.line ?? 0) - (b.line ?? 0));
  return once;
}

/** The pack id and version a pack file declares. */
export function packTag(doc: unknown): { id?: string; version?: string } {
  const o = obj(doc);
  return {
    ...(str(o?.pack_id) ? { id: str(o?.pack_id) } : {}),
    ...(str(o?.version) ? { version: str(o?.version) } : {}),
  };
}

/** The file name tamma-brain gives a pack version. */
export const packFileName = (version: string) => `pack-${version}.json`;

/** The JSON pointer of a workflow's stage, for a flow id's step. */
export function stagePointer(doc: unknown, workflow: string, stage: string): string | undefined {
  const found = selectWorkflow(doc, workflow);
  if (!found) return undefined;
  const i = list(found.w.stages).findIndex((s) => obj(s)?.stage_id === stage);
  return i < 0 ? undefined : joinPointer("/workflows", found.index, "stages", i);
}

export { liteInfo };
