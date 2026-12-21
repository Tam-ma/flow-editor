/** The versions that a publish may take, read and checked. */
import { diffVersions, newestFile } from "@flow-editor/core";
import { useEffect, useRef, useState } from "react";
import {
  type FlowEntry,
  type FlowVersionFile,
  failure,
  type Host,
  HostError,
  type Listing,
} from "../host.ts";
import type { SourceContract, SourceDef } from "../sources.ts";
import { type AnyAdapter, type Reader, type ReadVersion, readVersions } from "../versions/read.ts";
import type { PublishRequest } from "./host.ts";
import { referenceOf } from "./reference.ts";
import { type Candidate, type PublishRules, rulesOf } from "./rules.ts";

/** A version that is not published, as the dialog lists it. */
export interface Choice {
  folder: string;
  id: string;
  version: string;
  file: string;
  /** What it is called, when that is not its id. */
  title?: string;
  text: string;
  note: string;
  /**
   * The one changelog field the note was read from: the flow's own (null), or the playbook's with
   * this id. Absent when it is no one field's.
   */
  noteFrom?: string | null;
  /** What changed since the published version before it, in words. */
  changes: string[];
  problems: string[];
}

export interface PublishSource {
  source: SourceDef;
  contract: SourceContract;
  listing: Listing;
  reader: Reader;
  /** Whether the file, by its path, is open with changes that are not saved. */
  unsaved(path: string): boolean;
}

/** What changed since the newest published version below this one; nothing for the first. */
function changesOf(
  { versions }: AnyAdapter,
  { catalog }: SourceContract,
  files: readonly ReadVersion[],
  own: ReadVersion,
): string[] {
  if (!versions?.reads(own.version) || !own.doc) return [];
  const below = files.filter(
    (f) =>
      f.published &&
      f.doc &&
      versions.reads(f.version) &&
      versions.compare(f.version, own.version) < 0,
  );
  const before = newestFile(versions, below);
  if (!before) return [];
  const earlier = below
    .filter((f) => f !== before)
    .sort((a, b) => versions.compare(a.version, b.version))
    .map((f) => f.doc);
  const { changes } = diffVersions(versions, before.doc, own.doc, { catalog, earlier });
  return changes.map((c) => (c.part === undefined ? c.text : `${c.part}: ${c.text}`));
}

/** What the host is asked to publish, with what a review needs to judge it. */
export async function requestOf(
  host: Host,
  source: SourceDef,
  summary: string,
  choices: readonly Choice[],
): Promise<PublishRequest> {
  // Without a checkout of the source, the checks use the editor's copies, and so does the review.
  const files = await host.readContract(source.id).catch((e: unknown) => {
    if (e instanceof HostError && e.kind === "not-a-checkout") return [];
    throw e;
  });
  const reference = referenceOf(
    source,
    files,
    choices.map((c) => c.text),
  );
  if (!reference) {
    throw new Error(
      `The review needs ${source.displayName}'s schema and catalog, and neither the ${source.displayName} folder on this computer nor the editor has them. Choose a ${source.displayName} folder that has them.`,
    );
  }
  return {
    summary,
    flows: choices.map(({ folder: _, problems: __, title: ___, ...flow }) => flow),
    reference,
  };
}

async function read(
  from: PublishSource,
  rules: PublishRules,
  entry: FlowEntry,
  file: FlowVersionFile,
): Promise<Choice> {
  const { source, contract, listing, reader } = from;
  const { known, why } = listing.published;
  const choice: Choice = {
    folder: entry.folder ?? "",
    id: entry.id,
    version: file.version,
    file: file.file,
    text: "",
    note: "",
    changes: [],
    problems: [],
  };
  try {
    const adapter = contract.adapter(0);
    const files = await readVersions(reader, adapter, entry, listing.published);
    const own = files.find((f) => f.version === file.version);
    if (own?.text == null) {
      return { ...choice, problems: [`it cannot be read: ${own?.why ?? "it is gone"}`] };
    }
    choice.text = own.text;
    const { title } = source.head(own.doc);
    if (title) choice.title = title;
    if (!known) return { ...choice, problems: [`nobody can say what is published: ${why}`] };
    const candidate: Candidate = {
      version: file.version,
      text: choice.text,
      file: `flows/${entry.id}/${file.version}.json`,
      published: files.filter((f) => f.published),
      ...(source.callsFlows
        ? {
            knownFlows: new Map(
              listing.flows
                .filter((e) => e.versions.length)
                .map((e) => [e.id, e.versions.map((v) => v.version)]),
            ),
          }
        : {}),
    };
    choice.note = rules.note(candidate);
    const noteFrom = rules.noteFrom(candidate);
    if (noteFrom !== undefined) choice.noteFrom = noteFrom;
    choice.changes = changesOf(adapter, contract, files, own);
    choice.problems = rules.problems(candidate);
  } catch (e) {
    choice.problems = [`it cannot be read: ${failure(e)}`];
  }
  if (from.unsaved(file.path)) {
    choice.problems = [UNSAVED, ...choice.problems];
  }
  return choice;
}

/** What is said of a version whose file is open with changes that are not saved. */
export const UNSAVED = "it has changes that are not saved: save them first";

/** The versions to choose from, read now. */
export function readChoices(from: PublishSource, id: string, version: string): Promise<Choice[]> {
  const rules = rulesOf(from.source, from.contract);
  return Promise.all(draftsOf(from.listing, id, version).map(([e, f]) => read(from, rules, e, f)));
}

/** The version that is open, and then the newest version of each other flow that is a draft. */
export function draftsOf(listing: Listing, id: string, version: string) {
  const files: [FlowEntry, FlowVersionFile][] = [];
  for (const entry of listing.flows) {
    const file =
      entry.id === id
        ? entry.versions.find((v) => v.version === version)
        : entry.versions.at(-1)?.published === false
          ? entry.versions.at(-1)
          : undefined;
    if (file) files.push([entry, file]);
  }
  return files.sort(([a], [b]) => Number(b.id === id) - Number(a.id === id));
}

/** The choices, read again when the flows are listed again; null until they have been read once. */
export function useChoices(from: PublishSource, id: string, version: string): Choice[] | null {
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const now = useRef(from);
  now.current = from;
  const { listing } = from;
  useEffect(() => {
    let live = true;
    const start = { ...now.current, listing };
    const rules = rulesOf(start.source, start.contract);
    void Promise.all(draftsOf(listing, id, version).map(([e, f]) => read(start, rules, e, f))).then(
      (all) => {
        if (live) setChoices(all);
      },
    );
    return () => {
      live = false;
    };
  }, [listing, id, version]);
  return choices;
}
