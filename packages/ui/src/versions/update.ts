/** Giving callers that a version leaves behind a new version of their own, that takes it. */
import {
  type ActionCatalog,
  type Caller,
  type KnownFlow,
  type Stamped,
  updateRanges,
} from "@flow-editor/core";
import type { Listing } from "../host.ts";
import { sourceOf } from "../sources.ts";
import { type AnyAdapter, type OpenText, type Reader, readVersions } from "./read.ts";

/** The calls that one file makes, or one text that is open. */
export interface Group {
  key: string;
  first: Caller;
  calls: Caller[];
}

export function groupsOf(callers: readonly Caller[]): Group[] {
  const out: Group[] = [];
  for (const c of callers) {
    const there = out.find(
      ({ first }) =>
        first.source === c.source &&
        first.id === c.id &&
        first.version === c.version &&
        first.unsaved === c.unsaved,
    );
    if (there) there.calls.push(c);
    else {
      const name = `${c.source}-${c.id}`;
      // A flow has another one when a text of it is open.
      const key = out.some((g) => g.key === name) ? `${name}-${c.version}` : name;
      out.push({ key, first: c, calls: [c] });
    }
  }
  return out;
}

/** Why a caller in another file cannot be changed from here; null when it can. */
export function blockedWhy(
  { first }: Group,
  source: string,
  drafts: readonly OpenText[],
): string | null {
  if (first.source !== source) {
    return `${sourceOf(first.source).displayName} flows are not changed from here: open that source.`;
  }
  if (first.unsaved) return "It is open and not saved: change the range there.";
  return drafts.some((d) => d.source === source && d.id === first.id)
    ? `${first.id} has changes that are not saved: save them first.`
    : null;
}

/** The next version of a caller, with ranges that take `version` on `calls`. */
export async function updatedCaller(
  from: { reader: Reader; adapter: AnyAdapter; listing: Listing; catalog: ActionCatalog },
  flows: readonly KnownFlow[],
  id: string,
  calls: readonly Caller[],
  version: string,
): Promise<Stamped<unknown>> {
  const { reader, adapter, listing, catalog } = from;
  const entry = listing.flows.find((e) => e.id === id);
  const flow = flows.find((f) => f.source === adapter.source && f.id === id);
  if (!entry || !flow) throw new Error(`${id} is no longer in the checkout`);
  const files = await readVersions(reader, adapter, entry, listing.published);
  // By the checkout's own rules, not the editor's copy that the list of flows was read by.
  const versions = adapter.versions ?? flow.versions;
  return updateRanges<unknown>({ ...flow, files, versions }, calls, version, { catalog });
}
