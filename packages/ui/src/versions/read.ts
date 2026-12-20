/** Reading the versions of a flow, and the flows of every source that may call it. */
import {
  type KnownFlow,
  newestFile,
  type SourceAdapter,
  type SourceId,
  type VersionFile,
} from "@flow-editor/core";
import { useEffect, useMemo, useState } from "react";
import { type FlowEntry, failure, type Host, type Listing } from "../host.ts";
import { SOURCES, sourceOf } from "../sources.ts";
import { sameText } from "../store.ts";

// biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
export type AnyAdapter = SourceAdapter<any>;

/** What reads versions: the host, and what it once said of a published one. */
export interface Reader {
  host: Host;
  /** The text of a version on origin/main, at the commit the listing named. */
  published(
    source: SourceId,
    id: string,
    version: string,
    revision: string | null,
  ): Promise<string>;
}

/** A version's file, with its text. */
// biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
export interface ReadVersion extends VersionFile<any> {
  /** Null when the file could not be read, for the reason in `why`. */
  text: string | null;
  why?: string;
  /** The file in the checkout; none for a version that is only on origin/main. */
  path?: string;
}

/** A text as a version's content; `why` when it has none. */
export function contentOf(
  adapter: AnyAdapter,
  text: string,
): Pick<ReadVersion, "doc" | "text" | "why"> {
  const { doc } = adapter.parse(text);
  return { doc, text, ...(doc === null ? { why: "it does not parse" } : {}) };
}

async function contentFrom(adapter: AnyAdapter, read: Promise<string>) {
  try {
    return contentOf(adapter, await read);
  } catch (e) {
    return { doc: null, text: null, why: failure(e) };
  }
}

/** The versions of a flow; a listing's entry of it, or only some of that. */
type Versions = Pick<FlowEntry, "id" | "versions" | "ahead">;

/**
 * The versions of a flow, in the checkout and on its origin/main. A published one has the text it
 * has there, never the one the checkout has in its place: that only says whether it `differs`.
 */
export function readVersions(
  reader: Reader,
  adapter: AnyAdapter,
  entry: Versions,
  published: Listing["published"],
): Promise<ReadVersion[]> {
  const { source } = adapter;
  const shipped = (version: string) =>
    reader.published(source, entry.id, version, published.revision);
  return Promise.all([
    ...entry.versions.map(async (v): Promise<ReadVersion> => {
      const { version, path } = v;
      const local = reader.host.readFlow(source, entry.id, version, v.file);
      if (!v.published) {
        return { version, published: v.published, path, ...(await contentFrom(adapter, local)) };
      }
      const [there, here] = await Promise.all([
        contentFrom(adapter, shipped(version)),
        local.catch(() => null),
      ]);
      const differs = there.text !== null && (here === null || !sameText(here, there.text));
      return { version, published: true, path, ...there, ...(differs ? { differs } : {}) };
    }),
    ...entry.ahead.map(
      async (version): Promise<ReadVersion> => ({
        version,
        published: true,
        away: true,
        ...(await contentFrom(adapter, shipped(version))),
      }),
    ),
  ]);
}

export interface Flows {
  flows: KnownFlow[];
  /** What could not be read, so that a call in it would not be seen. */
  unread: string[];
}

/** A text of a flow that is open and not saved, of any source. */
export interface OpenText {
  source: SourceId;
  folder: string | null;
  id: string;
  version: string;
  /** Null while it does not parse. */
  // biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
  doc: any;
}

const versionsOf = (source: SourceId) => sourceOf(source).contract?.([]).adapter(0);

/** One source's flows, each with the content of its newest version only. */
async function flowsOf(reader: Reader, source: SourceId): Promise<Flows> {
  const { displayName } = sourceOf(source);
  const adapter = versionsOf(source);
  const versions = adapter?.versions;
  if (!adapter || !versions) return { flows: [], unread: [] };
  let listing: Listing;
  try {
    listing = await reader.host.listFlows(source);
  } catch (e) {
    return { flows: [], unread: [`${displayName}'s flows (${failure(e)})`] };
  }
  const { published, problems } = listing;
  const unread = [...problems];
  if (!published.known) {
    unread.push(`versions that are only on origin/main (${published.why ?? "git did not say"})`);
  }
  const flows = await Promise.all(
    listing.flows.map(async (entry): Promise<KnownFlow> => {
      const { id, folder, ahead } = entry;
      const files: VersionFile[] = [
        ...entry.versions.map((v) => ({ version: v.version, published: v.published, doc: null })),
        ...ahead.map((version) => ({ version, published: true, away: true, doc: null })),
      ];
      const last = newestFile(versions, files);
      if (last) {
        const only = (v: string) => v === last.version;
        const [read] = await readVersions(
          reader,
          adapter,
          {
            id,
            versions: entry.versions.filter((v) => only(v.version)),
            ahead: ahead.filter(only),
          },
          published,
        );
        last.doc = read?.doc ?? null;
        if (last.doc === null) unread.push(`${id} ${last.version} (${read?.why})`);
      }
      return { source, folder, id, versions, files };
    }),
  );
  return { flows, unread };
}

/** The flows with the texts that are open: they call too, though no file says so yet. */
function withOpen(known: Flows, open: readonly OpenText[]): Flows {
  const flows = [...known.flows];
  const unread = [...known.unread];
  for (const { source, folder, id, version, doc } of open) {
    const versions = versionsOf(source)?.versions;
    if (!versions) continue;
    if (doc === null) {
      unread.push(`${id} ${version} (it is open, and does not parse)`);
      continue;
    }
    const file: VersionFile = { version, published: false, doc, unsaved: true };
    const at = flows.findIndex((f) => f.source === source && f.id === id);
    const there = flows[at];
    if (there) flows[at] = { ...there, files: [file, ...there.files] };
    else flows.push({ source, folder, id, versions, files: [file] });
  }
  return { flows, unread };
}

/**
 * Every source's flows, read again when `listing` is another one, with the texts that are open;
 * null until they have been read once.
 */
export function useKnownFlows(
  reader: Reader,
  listing: unknown,
  open: readonly OpenText[],
): Flows | null {
  const [read, setRead] = useState<Flows | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another listing asks for another read
  useEffect(() => {
    let live = true;
    void Promise.all(SOURCES.map((s) => flowsOf(reader, s.id))).then((all) => {
      if (!live) return;
      setRead({
        flows: all.flatMap((x) => x.flows),
        unread: [...new Set(all.flatMap((x) => x.unread))].sort(),
      });
    });
    return () => {
      live = false;
    };
  }, [reader, listing]);
  return useMemo(() => read && withOpen(read, open), [read, open]);
}
