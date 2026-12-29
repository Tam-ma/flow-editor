import type { OpenPoint } from "./host.ts";

/** The most that is shown of them, and of each, as in the question before the window is closed. */
const SHOWN = 8;
const LONGEST = 160;

/** The points as lines, each once. */
export function lines(points: OpenPoint[]): string[] {
  const all = new Set(points.map((p) => `${p.file}: ${p.message}`));
  const shown = [...all]
    .slice(0, SHOWN)
    .map((l) => (l.length > LONGEST ? `${l.slice(0, LONGEST - 1)}…` : l));
  return all.size > SHOWN ? [...shown, `and ${all.size - SHOWN} more`] : shown;
}

/** What is said before something is closed that they are lost with. */
export const forgets = (what: "the editor is" | "these flows are") =>
  `These points must still be fixed, and they will not be remembered once ${what} closed:`;
