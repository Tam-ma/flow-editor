import type { Need } from "@flow-editor/core";

/** A few things in a sentence: `a`, `a and b`, `a, b and c`. */
export const listed = (all: readonly string[]): string =>
  all.length < 2 ? (all[0] ?? "") : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;

/** What a version needs, as `engine 2, gateway 0.2.0`; empty when nothing is known. */
export const needWords = (needs: readonly Need[] | undefined): string =>
  (needs ?? []).map((n) => `${n.name} ${n.least}`).join(", ");

export const plural = (n: number, one: string, more = `${one}s`): string =>
  `${n} ${n === 1 ? one : more}`;

/** Whether nobody can say, as the history and the lists of versions put it. */
export const publishedWords = (published: boolean | null): string =>
  published === null ? "published or not is unknown" : published ? "published" : "not published";
