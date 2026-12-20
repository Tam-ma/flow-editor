import type { ReactNode } from "react";

// What the window has to say, one message at a time: the most serious above the work, and the
// others in the list of problems below it. Nothing is lost while it still holds.

export type Level = "error" | "warn" | "ok" | "info";

const RANK: Record<Level, number> = { error: 0, warn: 1, ok: 2, info: 3 };

export interface Message {
  /** Tells it from the others, for React and for tests. */
  key: string;
  level: Level;
  text: ReactNode;
  /** The test id it has always had, where it has one. */
  testId?: string;
  /** What can be done about it, as a button beside it. */
  action?: { label: string; run: () => void; disabled?: boolean; testId?: string };
  /** It can be put away; without this, it goes when what it says no longer holds. */
  onClose?: () => void;
}

/** The most serious first; of those alike, the one given first. */
export const ordered = (all: readonly Message[]): Message[] =>
  all
    .map((m, i) => ({ m, i }))
    .sort((a, b) => RANK[a.m.level] - RANK[b.m.level] || a.i - b.i)
    .map(({ m }) => m);

/**
 * What the problems list is for: an error, a warning, or a note with something to do about it,
 * like raising a version. A note with nothing to do, that all went well or of what is so, is no
 * problem.
 */
export const isProblem = (m: Message): boolean =>
  m.level === "error" || m.level === "warn" || (m.level === "info" && m.action !== undefined);

/**
 * The messages after the first for the problems list. A note that is no problem shows above the
 * work when nothing more serious is there, and waits its turn while something is.
 */
export const listed = (all: readonly Message[]): Message[] =>
  ordered(all).slice(1).filter(isProblem);

/** What came of something the person did: saving, exporting, reading the settings. */
export interface Note {
  /** The work it is about: a new note about the same work takes the old one's place. */
  about: string;
  level: "error" | "warn" | "ok";
  text: string;
}

/**
 * The notes with one more. An error or warning takes the place of what was said of the same work;
 * a success also does, and of successes only the last stays.
 */
export function addNote(list: readonly Note[], note: Note): Note[] {
  return [
    ...list.filter((n) => n.about !== note.about && !(note.level === "ok" && n.level === "ok")),
    note,
  ];
}

/** The notes without those of some work, or without those that `gone` says no longer hold. */
export function dropNotes(
  list: readonly Note[],
  gone: readonly string[] | ((n: Note) => boolean),
): Note[] {
  const drop = typeof gone === "function" ? gone : (n: Note) => gone.includes(n.about);
  return list.filter((n) => !drop(n));
}
