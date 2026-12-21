import {
  type ActionCatalog,
  adoptSource,
  applyStyle,
  type Bump,
  cloneTracked,
  contractIssue,
  fieldTitle,
  type Issue,
  joinPointer,
  type LocatedIssue,
  locate,
  parseJson,
  positionAt,
  type SourceAdapter,
  styleOf,
  trackSource,
  type ValidationContext,
  validateText,
  writeTracked,
} from "@flow-editor/core";
import { checkPack } from "./checks.ts";
import { liteInfo, pinnedCatalog, pinnedContract } from "./contract.ts";
import { liteEditor } from "./editor.ts";
import { selectWorkflow, toGraph, type WorkflowSelector } from "./graph.ts";
import { liteVersions } from "./pack-versions.ts";
import { checkRequires } from "./requires.ts";
import { nextLiteVersion, parseLiteVersion } from "./semver.ts";
import type { LitePack } from "./types.ts";
import { list, obj, str, workflowsOf } from "./types.ts";
import { checkPackSet, packBump, type VersionFinding, workflowBump } from "./versions.ts";

export * from "./checkout.ts";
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
  workflowFeatures,
  workflowIds,
} from "./graph.ts";
export { liteVersions } from "./pack-versions.ts";
export * from "./releases.ts";
export {
  checkRequires,
  type MinimumRequires,
  minimumRequires,
  requirementsOf,
} from "./requires.ts";
export * from "./semver.ts";
export * from "./types.ts";
export * from "./versions.ts";

/**
 * Whether an issue is for workflow `index` to show: it is in it, or about the pack as a whole.
 * An entry of `workflows` that is not a workflow has no graph of its own, so it counts as the
 * pack's.
 */
function concerns(doc: unknown, issue: Issue, index: number | undefined): boolean {
  const m = /^\/workflows\/(\d+)(\/|$)/.exec(issue.pointer ?? "");
  if (!m) return true;
  const at = Number(m[1]);
  return at === index || !workflowsOf(doc).some((x) => x.index === at);
}

/** The editor's code for each of tamma-brain's version findings; the others are `version-bump`. */
const CODES: Partial<Record<VersionFinding["code"], Issue["code"]>> = {
  "range-missing": "unsatisfied-range",
  "requires-missing": "engine-too-low",
  "requires-too-low": "engine-too-low",
  "requires-unverified": "engine-too-low",
};

/** The calls a stage can make, by their titles. */
const CALLS = new Map(liteInfo(pinnedCatalog).calls.map((c) => [c.id, c.title]));

/** The names of a playbook's fields and of how a run ends: what a reason says in words. */
const NAMED = new Set([
  ...Object.values(
    (pinnedContract.schema as { definitions?: Record<string, { properties?: object }> })
      .definitions ?? {},
  ).flatMap((d) => Object.keys(d.properties ?? {})),
  ...((pinnedContract.catalog as { run_outcomes?: string[] }).run_outcomes ?? []),
]);

/** A call of tamma-brain's reasons (`tool:read_file`), with what it names as the playbook has it. */
const CALL_WORDS: Record<string, (value: string) => string> = {
  tool: (v) => `the tool ${v}`,
  check: (v) => `the ${v} check`,
  git_action: (v) => `the git action ${v}`,
  mcp_tool: (v) => {
    const at = v.indexOf("/");
    return at < 0
      ? `the MCP tool ${v}`
      : `the tool ${v.slice(at + 1)} of the MCP server ${v.slice(0, at)}`;
  },
};

/**
 * tamma-brain's reasons, with the words the editor has for the parts of a playbook, its fields,
 * calls and outcomes. What a playbook writes as a value (a step's id, a tool, a server) and a
 * playbook's id at the start of a pack-level reason stay as they are written.
 */
const oneReasonInWords = (reason: string) => {
  const space = reason.indexOf(" ");
  const hasPrefix = space > 1 && reason[space - 1] === ":";
  const prefix = hasPrefix ? reason.slice(0, space + 1) : "";
  const body = hasPrefix ? reason.slice(space + 1) : reason;
  const worded = body
    .replace(/\bstage '/g, "step '")
    .replace(/\bworkflow '/g, "playbook '")
    .split(/('[^']*')/)
    .map((part) =>
      // A step's or a playbook's id, quoted, is as the file has it.
      part.startsWith("'")
        ? part
        : part.replace(
            /\b(tool|check|git_action|mcp_tool):([^\s;,()]+)|\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g,
            (name, kind?: string, value?: string) =>
              kind && value !== undefined
                ? (CALL_WORDS[kind]?.(value) ?? name)
                : CALLS.has(name)
                  ? `the ${CALLS.get(name)} call`
                  : NAMED.has(name)
                    ? fieldTitle(name).toLowerCase()
                    : name,
          ),
    )
    .join("");
  return `${prefix}${worded}`;
};

const inWords = (reasons = "") => reasons.split("; ").map(oneReasonInWords).join("; ");

/**
 * The `requires` a finding asks for, which it ends with (`{"engine": ">=3", "gateway": ">=0.2.0"}
 * or higher`), with each field by its title: Engine ">=3" and Gateway ">=0.2.0", or higher.
 */
const toWrite = (f: VersionFinding) => {
  const json = f.message.slice(f.message.indexOf("{"));
  const end = json.indexOf("}");
  const fields = [...json.slice(0, end).matchAll(/"([^"]+)":\s*("[^"]*"|[^,}\s]+)/g)].map(
    ([, name = "", value]) => `${fieldTitle(name)} ${value}`,
  );
  const rest = json.slice(end + 1).trim();
  return fields.length ? `${fields.join(" and ")}${rest ? `, ${rest}` : ""}` : json;
};

/** What each finding says to the person; the rest, word for word, is its `detail`. */
const SAYS: Record<VersionFinding["code"], (f: VersionFinding, of: string) => string> = {
  "bump-too-small": (f, of) => {
    const m = /^(\S+) -> (\S+): needs a (\w+) bump \((.*)\), got/s.exec(f.message);
    const [, was = "", now, bump, reasons] = m ?? [];
    const least = nextLiteVersion(was, bump as Bump, []);
    if (!least) return `${of} needs a higher version for this change`;
    return `${of} needs version ${least} or higher for this change (now ${now}, previous ${was}): ${inWords(reasons)}`;
  },
  "changelog-missing": (_, of) => `${of} needs a changelog note that says what changed`,
  duplicate: () => "another file of this pack has the same version",
  mutated: () => "this version is published already and must not change: give the change a new one",
  "needless-bump": (_, of) => `nothing changed in ${of}, so it keeps the version it had`,
  "not-semver": (_, of) => `${of} needs a version of three numbers, such as 1.4.0`,
  "older-than-published": (f) => {
    const [, now, was] = /^(\S+) is not newer than the published (\S+);/.exec(f.message) ?? [];
    return `version ${now} is not newer than the published ${was}: to go back to an older one, give it a new, higher number`;
  },
  "range-missing": (_, of) =>
    `a step of ${of} starts another playbook without saying which versions fit, such as ^1.0`,
  "requires-missing": (f, of) =>
    `${of} is new, so it must say which engine and gateway it needs: ${toWrite(f)}`,
  "requires-too-low": (f, of) =>
    `${of} uses things that need a newer engine or gateway: write ${toWrite(f)}`,
  "requires-unverified": (_, of) =>
    `which gateway ${of} needs cannot be worked out: the gateway of the Lite folder is not known`,
  "workflow-version-reused": (_, of) =>
    `${of} has a version number that is used already, with other content`,
};

/** tamma-brain's version findings as issues. */
export function versionIssues(findings: readonly VersionFinding[]): Issue[] {
  return findings.map((f) => ({
    code: CODES[f.code] ?? "version-bump",
    severity: "error",
    rule: f.code,
    message: SAYS[f.code](f, f.workflow ? `playbook ${f.workflow}` : "the pack"),
    detail: `${f.message}${f.workflow ? ` (workflow ${f.workflow})` : ""}`,
    ...(f.pointer !== undefined ? { pointer: f.pointer } : {}),
  }));
}

/**
 * The Lite source, for one workflow of a pack (by id, or by its index in `workflows`). The pack
 * file is the document: every workflow's adapter reads and writes the whole file, and its graph
 * is that workflow, `<pack_id>/<workflow_id>`. Issues about the pack as a whole come with every
 * workflow; {@link validatePack} reports each once. `catalog` is the checkout's: edits fill in
 * values from it, so it must be the one the checks and the inspector use. Each of `errors`, the
 * contract files of the checkout that cannot be used, is an issue of every workflow.
 */
export function liteAdapter(
  which: WorkflowSelector,
  catalog: ActionCatalog = pinnedCatalog,
  errors: readonly { file: string; message: string; noCopy?: true }[] = [],
): SourceAdapter<LitePack> {
  // A contract file the checkout has but that cannot be used: what was checked is not what
  // tamma-brain checks, whatever else is found.
  const broken = errors.map((e) => contractIssue(e.file, "Lite", e.message, !e.noCopy));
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
              message: "a pack is a JSON object: it starts with { and ends with }",
              pointer: "",
            },
          ],
        };
      }
      return { doc: trackSource(text, value) as unknown as LitePack, issues };
    },
    // The text the document was read from, changed only where the document was.
    serialize: writeTracked,
    toGraph: (doc, catalog) => toGraph(doc, which, catalog),
    validateSource(doc, ctx) {
      const at = index(doc);
      // With a shipped version, the version rules check `requires` (see checkVersion).
      const own =
        ctx.shipped === undefined ? versionIssues(checkRequires(doc, undefined, ctx.catalog)) : [];
      return [...broken, ...[...checkPack(doc, ctx), ...own].filter((i) => concerns(doc, i, at))];
    },
    checksRequires: true,
    canonical(doc) {
      const w = pick(doc);
      if (!w) return null;
      const { version: _v, changelog: _c, ...rest } = w;
      return rest;
    },
    checkVersion(doc, shipped, ctx) {
      const at = index(doc);
      const isPrevious = ctx.measuredFrom === "previous";
      const published = isPrevious ? undefined : (ctx.published ?? [shipped]);
      return versionIssues(
        newVersion(doc, published, ctx, isPrevious ? shipped : undefined),
      ).filter((i) => concerns(doc, i, at));
    },
    validateWhole: (text, ctx) => inOrder([...broken, ...wholePack(text, ctx, which)]),
    readsVersion: (version) => parseLiteVersion(version) !== null,
    editor: liteEditor(which, catalog),
    versions: liteVersions,
    requiredBump(before, after, catalog) {
      // The same workflow in both, by its id: its place in the list may have moved.
      const b = pick(after);
      if (!b) return { bump: "major", reasons: ["removed"] };
      const a = selectWorkflow(before, str(b.workflow_id) ?? "")?.w;
      if (!a) return { bump: "minor", reasons: ["added"] };
      return workflowBump(a, b, catalog);
    },
  };
}

export { packBump };

/**
 * The text to save for `doc`, read from `original`: the same bytes but for what was edited, in
 * the file's own line endings. A document that was not read by the adapter (built in code) is
 * matched with the original value by value.
 */
export function writePack(original: string, doc: LitePack): string {
  const before = liteAdapter(0).parse(original).doc;
  const next = cloneTracked(doc);
  if (before) {
    adoptSource(next, before, (item) => {
      const o = obj(item);
      return str(o?.stage_id) ?? str(o?.workflow_id);
    });
  }
  return applyStyle(writeTracked(next), styleOf(original));
}

export interface PackValidationOptions {
  /**
   * Every published version of the pack, newer ones included: the version rules run against
   * them. An empty list says that nothing was published, so the pack is new; leaving it out says
   * that it is not known. `ctx.published` says the same, and `ctx.shipped` alone is taken as the
   * one published version.
   */
  history?: readonly unknown[];
}

const RANK = { error: 0, warning: 1, info: 2 } as const;

const inOrder = (issues: LocatedIssue[]): LocatedIssue[] =>
  issues.sort((a, b) => RANK[a.severity] - RANK[b.severity] || (a.line ?? 0) - (b.line ?? 0));

const placeIn =
  (text: string) =>
  (i: Issue): LocatedIssue => {
    try {
      if (i.offset !== undefined) return { ...i, ...positionAt(text, i.offset) };
      if (i.pointer !== undefined) return { ...i, ...locate(text, i.pointer) };
    } catch {
      // no position for this one
    }
    return i;
  };

/** Every check for a whole pack but the version rules: each workflow's, and the pack's own once. */
function packIssues(text: string, ctx: ValidationContext): LocatedIssue[] {
  const parsed = liteAdapter(0).parse(text);
  const place = placeIn(text);
  if (parsed.doc === null) return parsed.issues.map(place);
  const doc = parsed.doc;
  const { shipped: _, ...rest } = ctx;
  const found = checkPack(doc, rest);
  // The pack as a whole, whatever of it makes a graph; each workflow's own issues come below.
  const issues = [...parsed.issues, ...found.filter((i) => concerns(doc, i, -1))].map(place);
  for (const { index } of workflowsOf(doc)) {
    // Read and checked once for them all.
    const adapter: SourceAdapter<LitePack> = {
      ...liteAdapter(index),
      parse: () => ({ doc, issues: parsed.issues }),
      validateSource: () => found.filter((i) => concerns(doc, i, index)),
    };
    issues.push(...validateText(adapter, text, rest).issues);
  }
  const seen = new Set<string>();
  return issues.filter((i) => {
    const key = [i.code, i.severity, i.pointer ?? i.offset ?? "", i.message, i.detail ?? ""].join(
      "\u0000",
    );
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** {@link validatePack} as workflow `which` shows it: another workflow's issue is at no step. */
function wholePack(text: string, ctx: ValidationContext, which: WorkflowSelector): LocatedIssue[] {
  const issues = validatePack(text, ctx);
  const own = selectWorkflow(liteAdapter(0).parse(text).doc, which)?.index;
  return issues.map((i) => {
    const at = /^\/workflows\/(\d+)(\/|$)/.exec(i.pointer ?? "")?.[1];
    if (at === undefined || Number(at) === own) return i;
    const { nodeId: _, ...rest } = i;
    return rest;
  });
}

/**
 * Every check for a whole pack: each workflow's (the shared checks on its graph, and the Lite
 * source's), the pack's own once, and the version rules against `history` (or `ctx.shipped`).
 */
export function validatePack(
  text: string,
  ctx: ValidationContext,
  options: PackValidationOptions = {},
): LocatedIssue[] {
  const before = ctx.shipped === undefined ? null : liteAdapter(0).parse(ctx.shipped).doc;
  const isPrevious = ctx.measuredFrom === "previous" && options.history === undefined;
  const base = isPrevious
    ? undefined
    : (options.history ?? ctx.published ?? (before ? [before] : undefined));
  const doc = liteAdapter(0).parse(text).doc;
  return inOrder([
    ...packIssues(text, ctx),
    ...versionIssues(newVersion(doc, base, ctx, isPrevious ? before : undefined)).map(
      placeIn(text),
    ),
  ]);
}

/** What the version rules say of `doc`, which comes with the checkout's other drafts. */
function newVersion(
  doc: unknown,
  published: readonly unknown[] | undefined,
  ctx: ValidationContext,
  previous?: unknown,
): VersionFinding[] {
  const own = packTag(doc);
  const seen = new Set<string>();
  const from =
    published !== undefined || ctx.measuredFrom === "previous"
      ? [...(ctx.unpublished ?? []), ...(previous ? [previous] : [])]
      : [];
  const drafts = from.filter((d) => {
    const { id, version } = packTag(d);
    if (id !== own.id || version === own.version) return false;
    if (version !== undefined) {
      if (seen.has(version)) return false;
      seen.add(version);
    }
    return true;
  });
  // Last, so that what two of them share is found on this one.
  return checkPackSet([...drafts, doc], published, ctx.catalog)
    .filter((f) => f.file === drafts.length)
    .map(({ file: _, ...f }) => f);
}

/**
 * {@link validatePack} for several files, with the version rules over all of them together: one
 * version in two files, one workflow version with two contents, and each new version against the
 * ones before it. `base` is every published pack, when that is known (see {@link checkPackSet}).
 */
export function validatePacks(
  files: readonly { text: string; file?: string }[],
  ctx: ValidationContext,
  options: { base?: readonly unknown[] } = {},
): LocatedIssue[][] {
  const docs = files.map((f) => liteAdapter(0).parse(f.text).doc);
  const found = checkPackSet(docs, options.base, ctx.catalog);
  return files.map((f, i) =>
    inOrder([
      ...packIssues(f.text, { ...ctx, ...(f.file !== undefined ? { file: f.file } : {}) }),
      ...versionIssues(found.filter((x) => x.file === i)).map(placeIn(f.text)),
    ]),
  );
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
