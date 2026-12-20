import type { SourceAdapter } from "@flow-editor/core";
import { callsByKind } from "@flow-editor/source-lite";
import { useEffect, useMemo, useState } from "react";
import type { Listing } from "../host.ts";
import { type FilePart, parsed, type SourceContract, type SourceDef } from "../sources.ts";
import type { OpenText, Reader } from "../versions/read.ts";
import { newest } from "../versions.ts";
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
  /** The checkout's file, or of a published one a name of its own. */
  path: string;
  /** The text that was counted, for a published version: the checkout may have another. */
  text?: string;
  /** Why this version counts, when it is not just the newest file. */
  note?: "published" | "not saved";
  /** Which flow of the file, when that holds several. */
  part?: { id: string; at: number };
  step: string;
  /** How many of its steps do. */
  steps: number;
  /** None of them names it: they run it as steps of their kind do. */
  byKind: boolean;
}

export interface Usage {
  /** Null while the flows are being read. */
  by: ReadonlyMap<string, UsedIn[]> | null;
  /** The flows that could not be read, so nothing is known of them. */
  unread: string[];
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

interface Runs {
  step: string;
  keys: { key: string; byKind: boolean }[];
}

/**
 * The actions each step of one flow runs: its own, and for Lite those its stage calls, or runs by
 * its kind when it names none.
 */
function usesOf(
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  adapter: SourceAdapter<any>,
  contract: SourceContract,
  doc: unknown,
): Runs[] {
  const graph = adapter.toGraph(doc, contract.catalog);
  return graph.nodes.map((n) => {
    const own = n.action ? [{ key: keyOf(n.action), byKind: false }] : [];
    const stage = adapter.source === "lite" ? adapter.editor?.step(doc, n.id) : undefined;
    if (!stage) return { step: n.id, keys: own };
    const named = (Array.isArray(stage.exact_calls) ? stage.exact_calls : []).flatMap((c) => {
      const type = obj(c)?.type;
      return typeof type === "string" ? [type] : [];
    });
    const inside = (ids: string[], byKind: boolean) =>
      [...new Set(ids)].map((id) => ({ key: keyOf(id, true), byKind }));
    const keys = [...own, ...inside(named, false), ...inside(callsByKind(stage), true)];
    return { step: n.id, keys };
  });
}

interface Counted {
  flowId: string;
  version: string;
  path: string;
  doc: unknown;
  text?: string;
  note?: UsedIn["note"];
}

/** Where a published version's own text is, as a name no file in a checkout has. */
export const publishedPath = (flowId: string, version: string) =>
  `origin/main/${flowId}/${version}.json`;

const at = (flowId: string, version: string) => `${flowId} ${version}`;

/** The newest published version of each flow, whether the checkout has it or not. */
const newestPublished = (listing: Listing | null): { id: string; version: string }[] =>
  (listing?.flows ?? []).flatMap(({ id, versions, ahead }) => {
    const here = versions.filter((v) => v.published).map((v) => v.version);
    const version = newest([...here, ...ahead]);
    return version === undefined ? [] : [{ id, version }];
  });

/**
 * Which flows use each action: by the newest published version of each, as it is on origin/main,
 * the newest one in the checkout when that is not published, and what is open and not saved. The
 * checkout's were read for the list of flows; only the published ones are read here, once for each
 * commit.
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
  const shipped = useMemo(() => newestPublished(listing), [listing]);
  const revision = listing?.published.revision ?? null;
  const [published, setPublished] = useState<{
    of: typeof shipped;
    /** By flow; undefined for one that could not be read. */
    texts: Map<string, string | undefined>;
  }>();
  useEffect(() => {
    let live = true;
    const read = async ({ id, version }: (typeof shipped)[number]) => {
      const text = reader.published(source.id, id, version, revision);
      return [id, await text.catch(() => undefined)] as const;
    };
    void Promise.all(shipped.map(read)).then((texts) => {
      if (live) setPublished({ of: shipped, texts: new Map(texts) });
    });
    return () => {
      live = false;
    };
  }, [reader, source, shipped, revision]);
  return useMemo(() => {
    if (!listing || !contract) return { by: listing ? null : new Map(), unread: [] };
    const here = listing.flows.flatMap(({ id, versions }) => {
      const file = versions.at(-1);
      return file && !file.published ? [{ id, file }] : [];
    });
    if (published?.of !== shipped || here.some(({ id }) => !headings[id])) {
      return { by: null, unread: [] };
    }
    const counted = new Map<string, Counted>();
    const count = (c: Counted) => counted.set(at(c.flowId, c.version), c);
    for (const { id, file } of here) {
      const { doc, version } = headings[id]!;
      count({ flowId: id, version, path: file.path, doc });
    }
    for (const { id, version } of shipped) {
      const text = published.texts.get(id);
      const doc = text === undefined ? undefined : parsed(text);
      const path = publishedPath(id, version);
      const said = text === undefined ? {} : { text };
      count({ flowId: id, version, path, doc, ...said, note: "published" });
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
            for (const { key, byKind } of keys) {
              const use = here.get(key);
              if (use) {
                use.steps++;
                use.byKind &&= byKind;
              } else here.set(key, { ...where, step, steps: 1, byKind });
            }
          }
          for (const [key, use] of here) by.set(key, [...(by.get(key) ?? []), use]);
        }
      } catch {
        unread.add(file.flowId);
      }
    }
    return { by, unread: [...unread] };
  }, [source, contract, listing, headings, shipped, published, drafts]);
}
