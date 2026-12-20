/** Raising a pack's versions, and its playbooks', by the least their changes need. */
import { type ActionCatalog, type Bump, bumpVersion, cloneTracked } from "@flow-editor/core";
import { selectWorkflow } from "./graph.ts";
import { bumpFrom, compareLiteVersions, formatLiteVersion, parseLiteVersion } from "./semver.ts";
import { type LitePack, str, workflowsOf } from "./types.ts";
import { packBump, workflowBump, workflowContent } from "./versions.ts";

export interface RaisedPack {
  doc: LitePack;
  /** The pack's version in `doc`. */
  version: string;
  /** What was raised, as `<pack or playbook> <version>`. */
  raised: string[];
  bump: Bump;
  reasons: string[];
}

/** The pack's other versions: a playbook's version names one content in all of them. */
export interface PackHistory {
  published: readonly unknown[];
  /** Not published: in the checkout, or open. */
  drafts: readonly unknown[];
}

type Json = Record<string, unknown>;

const RANK: Record<Bump, number> = { none: 0, patch: 1, minor: 2, major: 3 };

/** The newest of `versions`, as Lite orders them. */
function newestOf(versions: Iterable<string>): string | undefined {
  let last: string | undefined;
  for (const v of versions) {
    const now = parseLiteVersion(v);
    const was = last === undefined ? null : parseLiteVersion(last);
    if (now && (!was || compareLiteVersions(now, was) > 0)) last = v;
  }
  return last;
}

/** The release a version is, or is a pre-release of. */
const releaseOf = (version: string): string | undefined => {
  const v = parseLiteVersion(version);
  return v ? formatLiteVersion({ ...v, pre: "" }) : undefined;
};

const above = (a: string, b: string): boolean => {
  const [x, y] = [parseLiteVersion(a), parseLiteVersion(b)];
  return x !== null && y !== null && compareLiteVersions(x, y) > 0;
};

/** The smallest release a change of `was` that needs `need` may have, above all of `taken`. */
function next(was: string, need: Bump, taken: Iterable<string>): string | null {
  const from = releaseOf(was);
  const least = from === undefined ? null : bumpVersion(from, need === "none" ? "patch" : need);
  const last = newestOf(taken);
  if (least === null || last === undefined || above(least, last)) return least;
  const release = releaseOf(last) as string;
  return above(release, last) ? release : bumpVersion(release, "patch");
}

/** Whether going from `was` to `now` is at least the bump `need`. */
function enough(was: string, now: string, need: Bump): boolean {
  const [a, b] = [parseLiteVersion(was), parseLiteVersion(now)];
  const got = a && b ? bumpFrom(a, b) : null;
  return got !== null && RANK[got] >= RANK[need];
}

/**
 * `doc` with the smallest versions its changes since `before` allow: each changed playbook's, and
 * the pack's, above every version in `taken`. A playbook's is above every one it had in the
 * pack's `history`, unless that has the same content. A version that is enough already is kept,
 * and an unchanged playbook gets its old one back. Null when `doc` has them all, or when the
 * versions of `before` cannot be counted from.
 */
export function raisePack(
  doc: LitePack,
  before: LitePack,
  catalog: ActionCatalog,
  taken: readonly string[],
  history: PackHistory = { published: [], drafts: [] },
): RaisedPack | null {
  const { bump, reasons, workflows } = packBump(before, doc, catalog);
  const result = cloneTracked(doc);
  const raised: string[] = [];
  const clashes: string[] = [];
  for (const { w } of workflowsOf(result)) {
    const id = str(w.workflow_id) ?? "";
    const to = playbookVersion(id, w, workflows[id]?.bump, before, catalog, history, clashes);
    if (to === null || to === w.version) continue;
    w.version = to;
    raised.push(`${id} ${to}`);
  }
  const was = str(before.version) ?? "";
  const now = str(doc.version) ?? "";
  if (!parseLiteVersion(was)) return null;
  const free =
    parseLiteVersion(now) !== null && taken.every((v) => !parseLiteVersion(v) || above(now, v));
  if (!free || (bump !== "none" && !enough(was, now, bump))) {
    const to = next(was, bump, taken);
    if (to === null) return null;
    result.version = to;
    raised.unshift(`${str(doc.pack_id) ?? "the pack"} ${to}`);
  }
  if (raised.length === 0) return null;
  return { doc: result, version: result.version, raised, bump, reasons: [...clashes, ...reasons] };
}

/** The version playbook `w` should have; null when that cannot be said, or it is for its author. */
function playbookVersion(
  id: string,
  w: Json,
  changed: Bump | undefined,
  before: LitePack,
  catalog: ActionCatalog,
  history: PackHistory,
  clashes: string[],
): string | null {
  const now = str(w.version) ?? "";
  const content = workflowContent(w);
  const of = (packs: readonly unknown[]) =>
    packs
      .map((p) => selectWorkflow(p, id)?.w)
      .filter((x): x is Json => x !== undefined && parseLiteVersion(x.version) !== null);
  const published = of([before, ...history.published]);
  const all = [...published, ...of(history.drafts)];
  const versionOf = (x: Json) => x.version as string;
  const used = all.map(versionOf);
  /** Another pack has this version with other content. */
  const clash = all.some((x) => versionOf(x) === now && workflowContent(x) !== content);

  // Measured from the pack before, or, for a playbook that comes back, from its newest version.
  const there = selectWorkflow(before, id)?.w;
  const newest = newestOf(published.map(versionOf));
  const old = there ?? published.find((x) => versionOf(x) === newest);
  if (!old) {
    if (!clash) return null;
    clashes.push(`${id} ${now} is another playbook in another version of the pack`);
    return next(newestOf(used) ?? now, "patch", used);
  }
  const was = versionOf(old);
  if (!parseLiteVersion(was)) return null;
  const need = there && changed ? changed : workflowBump(old, w, catalog).bump;
  if (need === "none") return was;
  if (enough(was, now, need) && !clash) return now;
  if (clash && enough(was, now, need)) {
    clashes.push(`${id} ${now} has other content in another version of the pack`);
  }
  return next(was, need, used);
}
