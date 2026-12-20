/** Reading the versions of a flow, and the flows of every source that may call it. */
import {
  type ActionCatalog,
  type KnownFlow,
  newestFile,
  type SourceAdapter,
  type SourceId,
  type VersionFile,
} from "@flow-editor/core";
import { useEffect, useState } from "react";
import { type FlowEntry, failure, type Host, HostError } from "../host.ts";
import { SOURCES, sourceOf } from "../sources.ts";

// biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
export type AnyAdapter = SourceAdapter<any>;

/** A version's file, with its text. */
// biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
export interface ReadVersion extends VersionFile<any> {
  /** Null when the file could not be read, for the reason in `why`. */
  text: string | null;
  why?: string;
}

async function readVersion(
  host: Host,
  adapter: AnyAdapter,
  id: string,
  { version, published, file }: FlowEntry["versions"][number],
): Promise<ReadVersion> {
  try {
    const text = await host.readFlow(adapter.source, id, version, file);
    const { doc } = adapter.parse(text);
    return { version, published, doc, text, ...(doc === null ? { why: "it does not parse" } : {}) };
  } catch (e) {
    return { version, published, doc: null, text: null, why: failure(e) };
  }
}

export const readVersions = (
  host: Host,
  adapter: AnyAdapter,
  entry: Pick<FlowEntry, "id" | "versions">,
): Promise<ReadVersion[]> =>
  Promise.all(entry.versions.map((v) => readVersion(host, adapter, entry.id, v)));

/** The versions of a flow that are in the checkout; null until they have been read. */
export function useVersionFiles(
  host: Host,
  adapter: AnyAdapter,
  entry: FlowEntry | undefined,
): ReadVersion[] | null {
  const [read, setRead] = useState<{ of: unknown; files: ReadVersion[] } | null>(null);
  useEffect(() => {
    let live = true;
    if (!entry) return;
    void readVersions(host, adapter, entry).then((files) => {
      if (live) setRead({ of: entry, files });
    });
    return () => {
      live = false;
    };
  }, [host, adapter, entry]);
  if (!entry) return NONE;
  return read?.of === entry ? read.files : null;
}
const NONE: ReadVersion[] = [];

export interface Flows {
  flows: KnownFlow[];
  /** What could not be read, so that a call in it would not be seen. */
  unread: string[];
}

/** One source's flows, each with the content of its newest version only. */
async function flowsOf(host: Host, source: SourceId): Promise<Flows> {
  const def = sourceOf(source);
  const adapter = def.contract?.([]).adapter(0);
  const versions = adapter?.versions;
  if (!adapter || !versions) return { flows: [], unread: [] };
  let listing: Awaited<ReturnType<Host["listFlows"]>>;
  try {
    listing = await host.listFlows(source);
  } catch (e) {
    // No checkout with flows of this source.
    if (e instanceof HostError && e.kind === "not-a-checkout") return { flows: [], unread: [] };
    return { flows: [], unread: [`${def.displayName}'s flows (${failure(e)})`] };
  }
  const unread = [...listing.problems];
  const flows = await Promise.all(
    listing.flows.map(async (entry): Promise<KnownFlow> => {
      const files = entry.versions.map(
        ({ version, published }): VersionFile => ({ version, published, doc: null }),
      );
      const last = newestFile(versions, files);
      const there = entry.versions.find((v) => v.version === last?.version);
      if (last && there) {
        const { doc, why } = await readVersion(host, adapter, entry.id, there);
        last.doc = doc;
        if (why) unread.push(`${entry.id} ${last.version} (${why})`);
      }
      const { id, folder, ahead } = entry;
      return { source, folder, id, versions, files, ahead };
    }),
  );
  return { flows, unread };
}

/** Every source's flows, read again when `listing` is another one; null until they have been. */
export function useKnownFlows(host: Host, listing: unknown): Flows | null {
  const [read, setRead] = useState<{ of: unknown; known: Flows } | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all(SOURCES.map((s) => flowsOf(host, s.id))).then((all) => {
      if (!live) return;
      const known = {
        flows: all.flatMap((x) => x.flows),
        unread: all.flatMap((x) => x.unread).sort(),
      };
      setRead({ of: listing, known });
    });
    return () => {
      live = false;
    };
  }, [host, listing]);
  return read && read.of === listing ? read.known : null;
}

export interface Checked {
  adapter: AnyAdapter;
  catalog: ActionCatalog;
}
