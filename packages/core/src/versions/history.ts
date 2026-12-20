/** Every version of a file, or of a flow in it, with how each came from the one before. */
import type { ActionCatalog } from "../model.ts";
import type { Bump } from "../semver.ts";
import {
  bumpCovers,
  type Need,
  type SourceVersions,
  type VersionFile,
  verdictOf,
} from "./model.ts";

export interface HistoryRow {
  version: string;
  /** Null when nobody can say. */
  published: boolean | null;
  /** Whether its content can be read. */
  state: "here" | "unreadable";
  /** The open text, not the file. */
  unsaved?: boolean;
  /** It is only on origin/main, not in this checkout. */
  away?: boolean;
  /** The checkout's file has another content than the published one, which this row is about. */
  differs?: boolean;
  /** The file that has this version with other content: the two cannot both keep it. */
  reused?: string;
  note?: string;
  needs?: Need[];
  rollbackOf?: string;
  /** The versions of the files that hold it: more than one for a flow a pack left as it was. */
  files: string[];
  /** Those files themselves, or the open text; the first one has the content of this row. */
  held: readonly VersionFile[];
  /** The version before it. */
  before?: string;
  /** The file of that version. */
  beforeFile?: VersionFile;
  /** How far its number went from there. */
  took?: Bump;
  /** How far it had to, and why; left out when one of the two cannot be read. */
  needed?: Bump;
  reasons?: string[];
  enough?: boolean;
}

export interface HistoryOptions {
  catalog: ActionCatalog;
  /** One flow of the file, by id. */
  part?: string;
}

/** How far a version's number is from an earlier one's. */
export function bumpTaken(from: string, to: string): Bump {
  const numbers = (v: string) => v.split("-")[0]?.split(".") ?? [];
  const [a, b] = [numbers(from), numbers(to)];
  const at = b.findIndex((n, i) => n !== a[i]);
  return (["major", "minor", "patch"] as const)[at] ?? "none";
}

interface Group<Doc> {
  version: string;
  files: VersionFile<Doc>[];
  row: HistoryRow;
  doc: Doc | null;
  /** What it has, to tell two contents under one version apart. */
  content: string | null;
}

const anyPublished = (files: readonly { published: boolean | null }[]) =>
  files.some((f) => f.published) ? true : files.some((f) => f.published === null) ? null : false;

/** Orders versions, with those that cannot be read before all others. */
const orderOf =
  (versions: Pick<SourceVersions, "reads" | "compare">) =>
  (a: string, b: string): number => {
    const [ra, rb] = [versions.reads(a), versions.reads(b)];
    return ra && rb ? versions.compare(a, b) : ra ? 1 : rb ? -1 : a < b ? -1 : a > b ? 1 : 0;
  };

/**
 * What there was before `version` of a file, or of a flow in it, oldest first: what a comparison
 * from that version is measured with, so that it says what the history says.
 */
export function earlierDocs<Doc>(
  versions: SourceVersions<Doc>,
  files: readonly VersionFile<Doc>[],
  version: string,
  { part }: HistoryOptions,
): Doc[] {
  if (!versions.reads(version)) return [];
  const order = orderOf(versions);
  return [...files]
    .sort((a, b) => order(a.version, b.version))
    .flatMap((f) => {
      if (f.doc === null || f.unsaved) return [];
      const own = part === undefined ? f.version : versions.versionOf(f.doc, part);
      return own !== undefined && versions.reads(own) && order(own, version) < 0 ? [f.doc] : [];
    });
}

export function historyOf<Doc>(
  versions: SourceVersions<Doc>,
  files: readonly VersionFile<Doc>[],
  options: HistoryOptions,
): HistoryRow[] {
  const { catalog, part } = options;
  const order = orderOf(versions);
  const groups: Group<Doc>[] = [];
  const open: Group<Doc>[] = [];
  const byVersion = new Map<string, Group<Doc>[]>();
  for (const file of [...files].sort((a, b) => order(a.version, b.version))) {
    const { doc } = file;
    const version =
      part === undefined || doc === null ? file.version : versions.versionOf(doc, part);
    // A pack without the playbook. One that cannot be read may have it.
    if (version === undefined && doc !== null && !versions.head(doc, catalog, part)) continue;
    const name = version ?? file.version;
    const content = part === undefined || doc === null ? null : versions.content(doc, part);
    const there = file.unsaved ? [] : (byVersion.get(name) ?? []);
    const known = there.find((g) => g.content === content && g.doc !== null && doc !== null);
    if (known) {
      known.files.push(file);
      continue;
    }
    const first = there.find((g) => g.doc !== null);
    const row: HistoryRow = {
      version: name,
      published: file.published,
      state: doc === null ? "unreadable" : "here",
      files: [],
      held: [],
      ...(file.unsaved ? { unsaved: true } : {}),
      ...(first && doc !== null ? { reused: first.files[0]?.version ?? name } : {}),
    };
    const group = { version: name, files: [file], row, doc, content };
    if (file.unsaved) open.push(group);
    else {
      groups.push(group);
      byVersion.set(name, [...there, group]);
    }
  }
  groups.sort((a, b) => order(a.version, b.version));

  const docs = groups.flatMap((g) => (g.doc === null ? [] : [g.doc]));
  const placeOf = new Map(docs.map((d, i) => [d, i]));
  const fill = (g: Group<Doc>, before: Group<Doc> | undefined) => {
    const { row } = g;
    row.files = g.files.filter((f) => !f.unsaved).map((f) => f.version);
    row.held = g.files;
    row.published = anyPublished(g.files);
    if (g.files.every((f) => f.away)) row.away = true;
    if (g.files.some((f) => f.differs)) row.differs = true;
    if (g.doc !== null) {
      const head = versions.head(g.doc, catalog, part, before?.doc ?? undefined);
      if (head?.note !== undefined) row.note = head.note;
      if (head) row.needs = head.needs;
      if (head?.rollbackOf !== undefined) row.rollbackOf = head.rollbackOf;
    }
    if (!before) return;
    row.before = before.version;
    row.beforeFile = before.files[0] as VersionFile;
    row.took = bumpTaken(before.version, g.version);
    if (g.doc === null || before.doc === null) return;
    const earlier = docs.slice(0, placeOf.get(before.doc));
    const { bump, reasons } = verdictOf(
      versions.findings(before.doc, g.doc, catalog, part, earlier),
    );
    row.needed = bump;
    row.reasons = reasons;
    row.enough = bumpCovers(row.took, bump);
  };
  groups.forEach((g, i) => {
    fill(g, groups[i - 1]);
  });
  for (const g of open) {
    const known = versions.reads(g.version) && g.doc !== null;
    fill(
      g,
      groups.findLast((x) => !known || order(x.version, g.version) < 0),
    );
  }
  return [...open, ...groups.reverse()].map((g) => g.row);
}
