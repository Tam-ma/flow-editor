import type { EdgeKind } from "@flow-editor/core";

/**
 * What taking a route means, the same for every source: the good path, a failure or a refusal,
 * doing it again, a limit that was reached, or one way of several with no good or bad to it.
 */
export type Tone = "go" | "stop" | "again" | "limit" | "way";

/** Each reads on white as text (4.5:1 or more), and they differ in lightness as well as hue. */
export const TONES: Record<Tone, string> = {
  go: "#15803d",
  stop: "#c92a2a",
  again: "#7c3aed",
  limit: "#a35f00",
  way: "#1c64b5",
};

/** The colour of the one lane that several routes to the end share. */
export const LANE_COLOR = "#475569";

const OF_KIND: Partial<Record<EdgeKind, Tone>> = {
  next: "go",
  fork: "go",
  approved: "go",
  rejected: "stop",
  timeout: "limit",
};

/** The words of an outcome's name that say what it means. The first list that has one wins. */
const WORDS: [Tone, Set<string>][] = [
  [
    "stop",
    new Set(
      "fail failed failure denied deny reject rejected refused blocked error cancelled canceled halted aborted".split(
        " ",
      ),
    ),
  ],
  [
    "limit",
    new Set("exhausted expired timeout timedout limit limited exceeded overdue".split(" ")),
  ],
  ["again", new Set("retry retried revise revised revision again redo rework".split(" "))],
  [
    "go",
    new Set(
      "pass passed approve approved next done ok success succeeded complete completed responded".split(
        " ",
      ),
    ),
  ],
];

const NOT = new Set(["not", "no", "non", "never", "unknown"]);

/** `depth_limit`, `NeedsRevision` and `timed-out` as their words. */
const wordsOf = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/timed[\s_-]out/g, "timeout")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** What a route means, by its kind and, for an outcome, by its name. */
export function toneOf(route: { kind: EdgeKind; label?: string | undefined }): Tone {
  const known = OF_KIND[route.kind];
  if (known) return known;
  if (route.kind !== "on" || !route.label) return "way";
  const words = wordsOf(route.label);
  if (words.some((w) => NOT.has(w))) return "way";
  return WORDS.find(([, list]) => words.some((w) => list.has(w)))?.[0] ?? "way";
}

/** What a drawn route means: back to its own step, it does it again whatever its outcome. */
export const toneOfEdge = (e: {
  kind: EdgeKind;
  label?: string | undefined;
  from: string;
  to: string;
}): Tone => (e.from === e.to ? "again" : toneOf(e));
