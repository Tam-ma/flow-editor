import {
  type ActionCatalog,
  adoptSource,
  applyStyle,
  cloneTracked,
  type Issue,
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
import { checkFlow } from "./checks.ts";
import { pinnedCatalog } from "./contract.ts";
import { brainEditor } from "./editor.ts";
import { brainVersions } from "./flow-versions.ts";
import { toGraph } from "./graph.ts";
import { parseBrainVersion } from "./semver.ts";
import { type BrainFlow, flowTag, obj, str } from "./types.ts";
import {
  brainBump,
  checkAgainst,
  checkFlowSet,
  contentOf,
  type FlowSetOptions,
  versionIssues,
} from "./versions.ts";

export * from "./checkout.ts";
export * from "./contract.ts";
export { brainEditor } from "./editor.ts";
export { brainVersions } from "./flow-versions.ts";
export { invalidLoops, toGraph } from "./graph.ts";
export * from "./manifest.ts";
export * from "./semver.ts";
export {
  type BrainActivity,
  type BrainConnection,
  type BrainFlow,
  type BrainFlowchart,
  type BrainVariable,
  FLOW_VERSION,
  flowTag,
  POOLS,
  ROLLBACK_OF,
} from "./types.ts";
export {
  type BumpVerdict,
  brainBump,
  checkFlowSet,
  type FlowEntry,
  type FlowSetOptions,
  type VersionFinding,
} from "./versions.ts";

/**
 * The Brain source. `catalog` is what its structured edits offer; checks take theirs from the
 * context. Each of `errors`, the contract files of the checkout that cannot be used, is an issue
 * of every flow.
 */
export function createBrainAdapter(
  catalog: ActionCatalog = pinnedCatalog,
  errors: readonly { file: string; message: string }[] = [],
): SourceAdapter<BrainFlow> {
  // What was checked is not what Tamma checks, whatever else is found.
  const broken = errors.map(
    (e): Issue => ({
      code: "contract",
      severity: "error",
      message: `${e.file} in the Brain folder cannot be used, so the editor's own copy is used: ${e.message}`,
      pointer: "",
    }),
  );
  return {
    source: "brain",
    displayName: "Brain",
    parse(text) {
      const { value, issues } = parseJson(text);
      if (value === undefined) return { doc: null, issues };
      if (!obj(value)) {
        const message = "a Brain flow is a JSON object";
        return {
          doc: null,
          issues: [...issues, { code: "parse", severity: "error", message, pointer: "" }],
        };
      }
      return { doc: trackSource(text, value) as BrainFlow, issues };
    },
    // The text the document was read from, changed only where the document was.
    serialize: writeTracked,
    toGraph,
    validateSource: (doc, ctx) => [...broken, ...checkFlow(doc, ctx)],
    canonical: contentOf,
    readsVersion: (version) => parseBrainVersion(version) !== null,
    checkVersion: (doc, shipped, ctx) => checkAgainst(doc, shipped, ctx.published),
    requiredBump: (before, after) => brainBump(before, after),
    editor: brainEditor(catalog),
    versions: brainVersions,
  };
}

/** The Brain source with the pinned catalog. */
export const brainAdapter: SourceAdapter<BrainFlow> = createBrainAdapter();

/** What names an item of a list, so that a value given back whole keeps each item's text. */
const identify = (item: unknown): string | undefined => {
  const o = obj(item);
  const source = obj(o?.source);
  return source ? `${str(source.activity)}:${str(source.port) ?? ""}` : str(o?.id);
};

/**
 * The text to save for `doc`, read from `original`: the same bytes but for what was edited, in
 * the file's own line endings. A document that was not read by the adapter (built in code) is
 * matched with the original value by value.
 */
export function writeFlow(original: string, doc: BrainFlow): string {
  const before = brainAdapter.parse(original).doc;
  const next = cloneTracked(doc);
  if (before) adoptSource(next, before, identify);
  return applyStyle(writeTracked(next), styleOf(original));
}

export interface FlowFile {
  text: string;
  /** Its path, which must end in `<id>/<version>.json`. */
  file?: string;
}

export interface FlowsOptions extends Pick<FlowSetOptions, "complete"> {
  /** The other files of the flows folder: known to the checks, and not checked themselves. */
  others?: readonly FlowFile[];
  /** What is published, when that is known (see {@link FlowSetOptions.published}). */
  published?: readonly FlowFile[];
}

const RANK = { error: 0, warning: 1, info: 2 } as const;

/**
 * Every check for several flow files together: each on its own with every version of every flow known,
 * then the version rules over all of them. `files` has each file's issues, `other` those about no
 * file given, such as a published version that is gone.
 */
export function validateFlows(
  files: readonly FlowFile[],
  ctx: ValidationContext,
  options: FlowsOptions = {},
): { files: LocatedIssue[][]; other: Issue[] } {
  const adapter = createBrainAdapter(ctx.catalog);
  const entries = (list: readonly FlowFile[]) =>
    list.map(({ text }) => ({ text, doc: adapter.parse(text).doc }));
  const [head, others] = [entries(files), entries(options.others ?? [])];
  const knownFlows = new Map([...(ctx.knownFlows ?? [])].map(([id, v]) => [id, [...v]]));
  for (const { doc } of [...head, ...others]) {
    const { id, version } = flowTag(doc);
    if (id === undefined || version === undefined) continue;
    const versions = knownFlows.get(id) ?? [];
    if (!versions.includes(version)) versions.push(version);
    knownFlows.set(id, versions);
  }
  const found = checkFlowSet(head, {
    others,
    ...(options.published ? { published: entries(options.published) } : {}),
    ...(options.complete ? { complete: true } : {}),
  });
  const { shipped: _s, file: _f, ...rest } = ctx;
  return {
    files: files.map(({ text, file }, i) => {
      const own = validateText(adapter, text, {
        ...rest,
        knownFlows,
        ...(file !== undefined ? { file } : {}),
      }).issues;
      const versions = versionIssues(found.filter((f) => f.file === i)).map((x) => ({
        ...x,
        ...(x.pointer !== undefined ? locate(text, x.pointer) : positionAt(text, 0)),
      }));
      return [...own, ...versions].sort(
        (a, b) => RANK[a.severity] - RANK[b.severity] || (a.line ?? 0) - (b.line ?? 0),
      );
    }),
    other: versionIssues(found.filter((f) => f.file === undefined)),
  };
}
