/** Raising a pack's versions, and its playbooks', by the least their changes need. */
import {
  type ActionCatalog,
  type Bump,
  bumpsEnough,
  cloneTracked,
  compareVersions,
  nextVersion,
  parseVersion,
} from "@flow-editor/core";
import { selectWorkflow } from "./graph.ts";
import { type LitePack, str, workflowsOf } from "./types.ts";
import { packBump } from "./versions.ts";

export interface RaisedPack {
  doc: LitePack;
  /** The pack's version in `doc`. */
  version: string;
  /** What was raised, as `<pack or playbook> <version>`. */
  raised: string[];
  bump: Bump;
  reasons: string[];
}

/**
 * `doc` with the smallest versions its changes since `before` allow: each changed playbook's, and
 * the pack's, above every version in `taken`. A version that is enough already is kept, and an
 * unchanged playbook gets its old one back. Null when `doc` has them all, or when the versions of
 * `before` cannot be counted from.
 */
export function raisePack(
  doc: LitePack,
  before: LitePack,
  catalog: ActionCatalog,
  taken: readonly string[],
): RaisedPack | null {
  const { bump, reasons, workflows } = packBump(before, doc, catalog);
  const next = cloneTracked(doc);
  const raised: string[] = [];
  for (const { w } of workflowsOf(next)) {
    const id = str(w.workflow_id) ?? "";
    const was = str(selectWorkflow(before, id)?.w.version);
    const need = workflows[id]?.bump;
    if (was === undefined || need === undefined || !parseVersion(was)) continue;
    const now = str(w.version) ?? "";
    if (need === "none" ? now === was : bumpsEnough(was, now, need)) continue;
    const to = need === "none" ? was : nextVersion(was, need, []);
    if (to === null) continue;
    w.version = to;
    raised.push(`${id} ${to}`);
  }
  const was = str(before.version) ?? "";
  const now = str(doc.version) ?? "";
  if (!parseVersion(was)) return null;
  const free =
    parseVersion(now) !== null &&
    taken.every((v) => !parseVersion(v) || compareVersions(now, v) > 0);
  if (!free || !bumpsEnough(was, now, bump)) {
    const to = nextVersion(was, bump, taken);
    if (to === null) return null;
    next.version = to;
    raised.unshift(`${str(doc.pack_id) ?? "the pack"} ${to}`);
  }
  return raised.length ? { doc: next, version: next.version, raised, bump, reasons } : null;
}
