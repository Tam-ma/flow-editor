import type { OpenPoint } from "./host.ts";

/** The most that is shown of them, and of each, as in the question before the window is closed. */
const SHOWN = 8;
const LONGEST = 160;

/** The points as lines, one for each. */
export function lines(points: OpenPoint[]): string[] {
  const shown = points
    .slice(0, SHOWN)
    .map(({ file, place, message }) => `${place === null ? file : `${file} ${place}`}: ${message}`)
    .map((l) => (l.length > LONGEST ? `${l.slice(0, LONGEST - 1)}…` : l));
  return points.length > SHOWN ? [...shown, `and ${points.length - SHOWN} more`] : shown;
}

/** What is said before the editor is closed: of these points, or when they can't be read. */
export const forgets = (points: OpenPoint[] | null): string =>
  points
    ? "These points must still be fixed, and they will not be remembered once the editor is closed:"
    : "Whether anything must still be fixed can't be read. If there are such points, they will not be remembered once the editor is closed.";
