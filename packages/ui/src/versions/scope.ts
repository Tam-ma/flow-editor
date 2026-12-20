/** What the Versions view is about: an open file or a flow in it, and each of its versions. */
import {
  type ActionCatalog,
  type HistoryRow,
  historyOf,
  type SourceVersions,
  valueText,
} from "@flow-editor/core";
import type { ReadVersion } from "./read.ts";

/** Names the open text among the versions. */
export const OPEN = "open";

export interface Subject {
  // biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
  versions: SourceVersions<any>;
  catalog: ActionCatalog;
  /** The flow of the file, by id, when it is about one. */
  part?: string;
  /** What a file is called. */
  fileWord: string;
  /** Every version there is, and the open text while it is not saved. */
  files: readonly ReadVersion[];
  rows: readonly HistoryRow[];
  /** What is open: a key of {@link at}. */
  open: string;
}

export interface Version {
  key: string;
  row: HistoryRow;
  // biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
  doc: any;
  text: string | null;
  why?: string;
}

/** A version that two files give other content has a row for each. */
export const keyOf = (row: HistoryRow): string =>
  row.unsaved ? OPEN : row.reused ? `${row.version}@${row.files[0]}` : row.version;

export function subjectOf(
  base: Omit<Subject, "rows" | "open"> & {
    /** The version of the file that is open. */
    version: string;
  },
): Subject {
  const { version, ...rest } = base;
  const { versions, catalog, part, files } = rest;
  const rows = historyOf(versions, files, { catalog, ...(part ? { part } : {}) });
  const here = rows.find((r) => r.unsaved) ?? rows.find((r) => r.files.includes(version));
  return { ...rest, rows, open: here ? keyOf(here) : version };
}

/** What a version is called in a list. */
export const nameOf = (subject: Subject, row: HistoryRow): string => {
  // A pack that cannot be read may or may not have the playbook: it has only its own version.
  const inFile = subject.part !== undefined && (row.reused || row.state === "unreadable");
  const where = inFile && row.files[0] ? ` in ${subject.fileWord} ${row.files[0]}` : "";
  const version = row.state === "unreadable" && where ? where.trim() : `${row.version}${where}`;
  return row.unsaved ? `${row.version} · the open text` : version;
};

/** The row of the version before `row`, when there is one. */
export const beforeOf = (subject: Subject, row: HistoryRow): HistoryRow | undefined =>
  row.beforeFile && subject.rows.find((r) => r.held.includes(row.beforeFile!));

/** One of the versions, with its content: of the flow alone when the subject is one. */
export function at(subject: Subject, key: string): Version | null {
  const { versions, part, rows } = subject;
  const row = rows.find((r) => keyOf(r) === key);
  if (!row) return null;
  const file = row.held[0] as ReadVersion | undefined;
  const { doc = null, text = null, why } = file ?? {};
  let own = text;
  // Nobody can say which piece of a text that does not parse is the flow's: that is shown whole.
  if (text !== null && part !== undefined && doc !== null) {
    const pointer = versions.pointer?.(doc, part);
    own = pointer === undefined ? "" : `${valueText(text, pointer)}\n`;
  }
  return { key, row, doc, text: own, ...(why ? { why } : {}) };
}

/**
 * The same version after the files changed: what was open has the key of its file once it is
 * saved. Null when it is gone.
 */
export const keyNow = (subject: Subject, key: string): string | null =>
  subject.rows.some((r) => keyOf(r) === key) ? key : key === OPEN ? subject.open : null;
