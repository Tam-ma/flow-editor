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
  /** `missing`: on origin/main, but not in this checkout. `unreadable`: there, and not JSON. */
  state: "here" | "unreadable" | "missing";
  /** The open text, not the file. */
  unsaved?: boolean;
  note?: string;
  needs?: Need[];
  rollbackOf?: string;
  /** The versions of the files that hold it: more than one for a flow a pack left as it was. */
  files: string[];
  /** The version before it. */
  before?: string;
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
  /** Versions on origin/main that the checkout does not have. */
  ahead?: readonly string[];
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
}

const anyPublished = (files: readonly { published: boolean | null }[]) =>
  files.some((f) => f.published) ? true : files.some((f) => f.published === null) ? null : false;

export function historyOf<Doc>(
  versions: SourceVersions<Doc>,
  files: readonly VersionFile<Doc>[],
  options: HistoryOptions,
): HistoryRow[] {
  const { catalog, part, ahead = [] } = options;
  const order = (a: string, b: string) => {
    const [ra, rb] = [versions.reads(a), versions.reads(b)];
    return ra && rb ? versions.compare(a, b) : ra ? 1 : rb ? -1 : a < b ? -1 : a > b ? 1 : 0;
  };
  const groups: Group<Doc>[] = [];
  const open: Group<Doc>[] = [];
  for (const file of [...files].sort((a, b) => order(a.version, b.version))) {
    const head = file.doc === null ? null : versions.head(file.doc, catalog, part);
    if (part !== undefined && !head) continue;
    const version = part === undefined ? file.version : (head?.version ?? file.version);
    const known = file.unsaved ? undefined : groups.find((g) => g.version === version);
    if (known) {
      known.files.push(file);
      continue;
    }
    const row: HistoryRow = {
      version,
      published: file.published,
      state: file.doc === null ? "unreadable" : "here",
      files: [],
      ...(file.unsaved ? { unsaved: true } : {}),
    };
    (file.unsaved ? open : groups).push({ version, files: [file], row, doc: file.doc });
  }
  if (part === undefined) {
    for (const version of ahead) {
      if (groups.some((g) => g.version === version)) continue;
      const row: HistoryRow = { version, published: true, state: "missing", files: [] };
      groups.push({ version, files: [], row, doc: null });
    }
  }
  groups.sort((a, b) => order(a.version, b.version));

  const fill = (g: Group<Doc>, earlier: readonly Group<Doc>[]) => {
    const { row } = g;
    row.files = g.files.filter((f) => !f.unsaved).map((f) => f.version);
    if (g.files.length) row.published = anyPublished(g.files);
    const before = earlier.at(-1);
    if (g.doc !== null) {
      const head = versions.head(g.doc, catalog, part, before?.doc ?? undefined);
      if (head?.note !== undefined) row.note = head.note;
      if (head) row.needs = head.needs;
      if (head?.rollbackOf !== undefined) row.rollbackOf = head.rollbackOf;
    }
    if (!before) return;
    row.before = before.version;
    row.took = bumpTaken(before.version, g.version);
    if (g.doc === null || before.doc === null) return;
    const docs = earlier.slice(0, -1).flatMap((x) => (x.doc === null ? [] : [x.doc]));
    const { bump, reasons } = verdictOf(versions.findings(before.doc, g.doc, catalog, part, docs));
    row.needed = bump;
    row.reasons = reasons;
    row.enough = bumpCovers(row.took, bump);
  };
  groups.forEach((g, i) => {
    fill(g, groups.slice(0, i));
  });
  for (const g of open) {
    const known = versions.reads(g.version);
    fill(
      g,
      groups.filter((x) => !known || order(x.version, g.version) < 0),
    );
  }
  return [...open, ...groups.reverse()].map((g) => g.row);
}
