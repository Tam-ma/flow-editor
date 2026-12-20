/** The versions that a publish may take, read and checked. */
import { useEffect, useState } from "react";
import {
  compareSemver,
  type FlowEntry,
  type FlowVersionFile,
  failure,
  type Host,
  type Listing,
} from "../host.ts";
import { parsed, type SourceContract, type SourceDef } from "../sources.ts";
import { newest } from "../versions.ts";
import { type Candidate, type PublishRules, rulesOf } from "./rules.ts";

/** A version that is not published, as the dialog lists it. */
export interface Choice {
  folder: string;
  id: string;
  version: string;
  file: string;
  text: string;
  note: string;
  problems: string[];
}

export interface PublishSource {
  source: SourceDef;
  contract: SourceContract;
  listing: Listing;
  /** Whether the file, by its path, is open with changes that are not saved. */
  unsaved(path: string): boolean;
}

async function read(
  host: Host,
  from: PublishSource,
  rules: PublishRules,
  entry: FlowEntry,
  file: FlowVersionFile,
): Promise<Choice> {
  const { source, listing } = from;
  const { revision, known, why } = listing.published;
  const choice: Choice = {
    folder: entry.folder ?? "",
    id: entry.id,
    version: file.version,
    file: file.file,
    text: "",
    note: "",
    problems: [],
  };
  try {
    choice.text = await host.readFlow(source.id, entry.id, file.version, file.file);
    if (!known || revision === null) {
      return { ...choice, problems: [`nobody can say what is published: ${why}`] };
    }
    const published = [
      ...entry.versions.filter((v) => v.published).map((v) => v.version),
      ...entry.ahead,
    ].sort(compareSemver);
    const base = newest(published);
    const wanted = source.parts ? published : base === undefined ? [] : [base];
    const texts = new Map(
      await Promise.all(
        wanted.map(
          async (v) =>
            [v, await host.readPublished(source.id, entry.id, v, revision)] as [string, string],
        ),
      ),
    );
    const shipped = base === undefined ? undefined : texts.get(base);
    const candidate: Candidate = {
      id: entry.id,
      version: file.version,
      text: choice.text,
      file: `flows/${entry.id}/${file.version}.json`,
      published,
      ...(shipped === undefined ? {} : { base: shipped }),
      earlier: source.parts ? [...texts.values()].map(parsed) : [],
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
    choice.problems = rules.problems(candidate);
  } catch (e) {
    choice.problems = [`it cannot be read: ${failure(e)}`];
  }
  if (from.unsaved(file.path)) {
    choice.problems = ["it has changes that are not saved: save them first", ...choice.problems];
  }
  return choice;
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

/** The choices, read once when this is first drawn; null until then. */
export function useChoices(
  host: Host,
  from: PublishSource,
  id: string,
  version: string,
): Choice[] | null {
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [start] = useState(from);
  useEffect(() => {
    let live = true;
    const rules = rulesOf(start.source, start.contract);
    void Promise.all(
      draftsOf(start.listing, id, version).map(([e, f]) => read(host, start, rules, e, f)),
    ).then((all) => {
      if (live) setChoices(all);
    });
    return () => {
      live = false;
    };
  }, [host, start, id, version]);
  return choices;
}
