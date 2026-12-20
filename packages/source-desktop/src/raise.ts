import {
  type ActionCatalog,
  type Bump,
  bumpsEnough,
  compareVersions,
  nextVersion,
  parseVersion,
  requiredBump,
  stableStringify,
} from "@flow-editor/core";
import { desktopEditor } from "./editor.ts";
import { type DesktopDoc, desktopAdapter } from "./index.ts";

export interface RaisedFlow {
  doc: DesktopDoc;
  version: string;
  /** What was raised, as `<id> <version>`. */
  raised: string[];
  bump: Bump;
  reasons: string[];
}

/**
 * `doc` with the smallest version its changes since `before` allow, above every version in
 * `taken`. Null when its version is enough already, or `before`'s cannot be counted from.
 */
export function raiseFlow(
  doc: DesktopDoc,
  before: DesktopDoc,
  catalog: ActionCatalog,
  taken: readonly string[],
): RaisedFlow | null {
  const text = (d: DesktopDoc) => stableStringify(desktopAdapter.canonical(d));
  const graph = (d: DesktopDoc) => desktopAdapter.toGraph(d, catalog);
  const { bump, reasons } = requiredBump(
    graph(before),
    text(before),
    graph(doc),
    text(doc),
    catalog,
  );
  if (!parseVersion(before.version)) return null;
  const free =
    parseVersion(doc.version) !== null &&
    taken.every((v) => !parseVersion(v) || compareVersions(doc.version, v) > 0);
  if (free && bumpsEnough(before.version, doc.version, bump)) return null;
  const version = nextVersion(before.version, bump, taken);
  if (version === null) return null;
  const next = desktopEditor.setField(doc, ["version"], version);
  return { doc: next, version, raised: [`${doc.id} ${version}`], bump, reasons };
}
