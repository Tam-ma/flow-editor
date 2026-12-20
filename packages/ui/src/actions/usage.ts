import type { SourceAdapter } from "@flow-editor/core";
import { useEffect, useMemo, useState } from "react";
import type { Host, Listing } from "../host.ts";
import { type FilePart, parsed, type SourceContract, type SourceDef } from "../sources.ts";
import { keyOf } from "./entries.ts";

/** A flow that uses an action, and the first step of it that does. */
export interface UsedIn {
  flowId: string;
  title: string;
  version: string;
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

/** Which flows use each action, from the newest version of each, or its text that is open. */
export function useUsage(props: {
  host: Host;
  source: SourceDef;
  contract: SourceContract | null;
  listing: Listing | null;
  drafts: readonly { source: string; id: string; version: string; doc: unknown }[];
}): Usage {
  const { host, source, contract, listing, drafts } = props;
  const [texts, setTexts] = useState<{ of: Listing; docs: Map<string, unknown> } | null>(null);
  useEffect(() => {
    if (!listing) return;
    let live = true;
    const read = async (id: string, version: string) => {
      try {
        return [id, parsed(await host.readFlow(source.id, id, version))] as const;
      } catch {
        return [id, undefined] as const;
      }
    };
    void Promise.all(
      listing.flows.flatMap((f) => {
        const latest = f.versions.at(-1);
        return latest ? [read(f.id, latest.version)] : [];
      }),
    ).then((docs) => {
      if (live) setTexts({ of: listing, docs: new Map(docs) });
    });
    return () => {
      live = false;
    };
  }, [host, source, listing]);
  return useMemo(() => {
    if (!listing || !contract) return { by: listing ? null : new Map(), unread: [] };
    if (texts?.of !== listing) return { by: null, unread: [] };
    const by = new Map<string, UsedIn[]>();
    const unread: string[] = [];
    const own = drafts.filter((d) => d.source === source.id && d.doc !== null);
    const all = new Map([
      ...listing.flows.flatMap((f) => {
        const version = f.versions.at(-1)?.version;
        return version === undefined
          ? []
          : [[f.id, { version, doc: texts.docs.get(f.id) }] as const];
      }),
      ...own.map((d) => [d.id, { version: d.version, doc: d.doc }] as const),
    ]);
    for (const [flowId, { version, doc }] of all) {
      try {
        if (!obj(doc)) throw new Error("no object");
        const parts: (FilePart | null)[] = source.parts?.(doc) ?? [null];
        for (const [at, part] of parts.entries()) {
          const title = part ? part.title || part.id : source.head(doc).title || flowId;
          for (const { step, keys } of usesOf(contract.adapter(at), contract, doc)) {
            for (const key of keys) {
              const list = by.get(key) ?? [];
              const last = list.at(-1);
              if (last?.flowId === flowId && last.part?.at === (part ? at : undefined)) {
                last.steps++;
              } else {
                const where = part ? { part: { id: part.id, at } } : {};
                list.push({ flowId, title, version, ...where, step, steps: 1 });
              }
              by.set(key, list);
            }
          }
        }
      } catch {
        unread.push(flowId);
      }
    }
    return { by, unread };
  }, [source, contract, listing, texts, drafts]);
}
