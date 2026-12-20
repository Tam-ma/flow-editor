import type { SourceAdapter } from "@flow-editor/core";
import { useEffect, useMemo, useState } from "react";
import type { FlowVersionFile, Listing } from "../host.ts";
import { type FilePart, parsed, type SourceContract, type SourceDef } from "../sources.ts";
import type { OpenText, Reader } from "../versions/read.ts";
import { keyOf } from "./entries.ts";

/** What is known of a flow from its newest version's file. */
export interface Heading {
  title: string;
  /** The flows the file holds, when it holds several. */
  parts: FilePart[];
  version: string;
  /** Undefined when it could not be read. */
  doc: unknown;
}

/** An unsaved text that is open, and the file it was opened from. */
export type Draft = OpenText & { path: string };

/** A version of a flow that uses an action, and the first step of it that does. */
export interface UsedIn {
  flowId: string;
  title: string;
  version: string;
  path: string;
  /** Why this version counts, when it is not just the newest file. */
  note?: "published" | "not saved";
  /** Which flow of the file, when that holds several. */
  part?: { id: string; at: number };
  step: string;
  /** How many of its steps do. */
  steps: number;
}

export interface Usage {
  /** Null while the flows are being read. */
  by: ReadonlyMap<string, UsedIn[]> | null;
  /** The flows that could not be read, so nothing is known of them. */
  unread: string[];
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** The actions each step of one flow runs: its own, and for Lite those its stage calls. */
function usesOf(
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  adapter: SourceAdapter<any>,
  contract: SourceContract,
  doc: unknown,
): { step: string; keys: string[] }[] {
  const graph = adapter.toGraph(doc, contract.catalog);
  return graph.nodes.map((n) => {
    const calls = adapter.source === "lite" ? adapter.editor?.step(doc, n.id)?.exact_calls : [];
    const inside = (Array.isArray(calls) ? calls : []).flatMap((c) => {
      const type = obj(c)?.type;
      return typeof type === "string" ? [keyOf(type, true)] : [];
    });
    return { step: n.id, keys: [...(n.action ? [keyOf(n.action)] : []), ...new Set(inside)] };
  });
}

interface Counted {
  flowId: string;
  version: string;
  path: string;
  doc: unknown;
  note?: UsedIn["note"];
}

const at = (flowId: string, version: string) => `${flowId} ${version}`;

/** The newest published version of each flow that has a newer one which is not. */
const olderPublished = (listing: Listing | null): { id: string; file: FlowVersionFile }[] =>
  (listing?.flows ?? []).flatMap(({ id, versions }) => {
    if (versions.at(-1)?.published !== false) return [];
    const file = versions.findLast((v) => v.published);
    return file ? [{ id, file }] : [];
  });

/**
 * Which flows use each action: by the newest version of each, the published one when that is
 * older, and what is open and not saved. The newest ones were read for the list of flows; only the
 * published ones are read here, once for each commit.
 */
export function useUsage(props: {
  reader: Reader;
  source: SourceDef;
  contract: SourceContract | null;
  listing: Listing | null;
  headings: Readonly<Record<string, Heading>>;
  drafts: readonly Draft[];
}): Usage {
  const { reader, source, contract, listing, headings, drafts } = props;
  const older = useMemo(() => olderPublished(listing), [listing]);
  const revision = listing?.published.revision ?? null;
  const [published, setPublished] = useState<{ of: typeof older; docs: Map<string, unknown> }>();
  useEffect(() => {
    let live = true;
    const read = async ({ id, file }: (typeof older)[number]) => {
      const key = at(id, file.version);
      try {
        return [
          key,
          parsed(await reader.published(source.id, id, file.version, revision)),
        ] as const;
      } catch {
        return [key, undefined] as const;
      }
    };
    void Promise.all(older.map(read)).then((docs) => {
      if (live) setPublished({ of: older, docs: new Map(docs) });
    });
    return () => {
      live = false;
    };
  }, [reader, source, older, revision]);
  return useMemo(() => {
    if (!listing || !contract) return { by: listing ? null : new Map(), unread: [] };
    const newest = listing.flows.flatMap((f) => {
      const file = f.versions.at(-1);
      return file ? [{ id: f.id, file }] : [];
    });
    if (published?.of !== older || newest.some(({ id }) => !headings[id])) {
      return { by: null, unread: [] };
    }
    const counted = new Map<string, Counted>();
    const count = (c: Counted) => counted.set(at(c.flowId, c.version), c);
    const late = new Map(older.map((o) => [o.id, o.file]));
    for (const { id, file } of newest) {
      const { doc, version } = headings[id]!;
      count({ flowId: id, version, path: file.path, doc });
      const old = late.get(id);
      if (old) {
        const doc = published.docs.get(at(id, old.version));
        count({ flowId: id, version: old.version, path: old.path, doc, note: "published" });
      }
    }
    for (const d of drafts) {
      if (d.source !== source.id || d.doc === null) continue;
      count({ flowId: d.id, version: d.version, path: d.path, doc: d.doc, note: "not saved" });
    }
    const by = new Map<string, UsedIn[]>();
    const unread = new Set<string>();
    for (const { doc, ...file } of counted.values()) {
      try {
        if (!obj(doc)) throw new Error("no object");
        const parts: (FilePart | null)[] = source.parts?.(doc) ?? [null];
        for (const [i, part] of parts.entries()) {
          const title = (part ? part.title || part.id : source.head(doc).title) || file.flowId;
          const where = { ...file, title, ...(part ? { part: { id: part.id, at: i } } : {}) };
          const here = new Map<string, UsedIn>();
          for (const { step, keys } of usesOf(contract.adapter(i), contract, doc)) {
            for (const key of keys) {
              const use = here.get(key);
              if (use) use.steps++;
              else here.set(key, { ...where, step, steps: 1 });
            }
          }
          for (const [key, use] of here) by.set(key, [...(by.get(key) ?? []), use]);
        }
      } catch {
        unread.add(file.flowId);
      }
    }
    return { by, unread: [...unread] };
  }, [source, contract, listing, headings, older, published, drafts]);
}
