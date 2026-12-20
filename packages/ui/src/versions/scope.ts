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
  /** The files there are, and the open text while it is not saved. */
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

export function subjectOf(
  base: Pick<Subject, "versions" | "catalog" | "part" | "files"> & {
    ahead: readonly string[];
    /** The version of the file that is open. */
    version: string;
  },
): Subject {
  const { ahead, version, ...rest } = base;
  const { versions, catalog, part, files } = rest;
  const rows = historyOf(versions, files, { catalog, ahead, ...(part ? { part } : {}) });
  const unsaved = rows.some((r) => r.unsaved);
  const here = rows.find((r) => r.files.includes(version));
  return { ...rest, rows, open: unsaved ? OPEN : (here?.version ?? version) };
}

export const keyOf = (row: HistoryRow): string => (row.unsaved ? OPEN : row.version);

/** What a version is called in a list. */
export const nameOf = (row: HistoryRow): string =>
  row.unsaved ? `${row.version} · the open text` : row.version;

/** One of the versions, with its content: of the flow alone when the subject is one. */
export function at(subject: Subject, key: string): Version | null {
  const { versions, part, files, rows } = subject;
  const row = rows.find((r) => keyOf(r) === key);
  if (!row) return null;
  const file = files.find((f) =>
    row.unsaved ? f.unsaved : !f.unsaved && f.version === row.files[0],
  );
  const { doc = null, text = null, why } = file ?? {};
  let own = text;
  if (text !== null && part !== undefined && doc !== null) {
    const pointer = versions.pointer?.(doc, part);
    own = pointer === undefined ? "" : `${valueText(text, pointer)}\n`;
  }
  return { key, row, doc, text: own, ...(why ? { why } : {}) };
}
