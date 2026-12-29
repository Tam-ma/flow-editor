import type { OpenPoint } from "./host.ts";

/** The most that is shown of them, and of each, as in the question before the window is closed. */
const SHOWN = 8;
const LONGEST = 160;

/** Where all of them are, each of them whole. */
const REST = "The whole list is in the publish window.";

/** A point as a line, whole. */
export const lineOf = ({ file, place, message }: OpenPoint): string =>
  `${place === null ? file : `${file} ${place}`}: ${message}`;

/** The points as lines, one for each, as far as there is room; and what is left out. */
export function lines(points: OpenPoint[]): string[] {
  let whole = true;
  const shown = points.slice(0, SHOWN).map((point) => {
    // By character, as the host counts them.
    const line = [...lineOf(point)];
    if (line.length <= LONGEST) return line.join("");
    whole = false;
    return `${line.slice(0, LONGEST - 1).join("")}…`;
  });
  const more = points.length - SHOWN;
  if (more > 0) return [...shown, `and ${more} more, not shown here. ${REST}`];
  return whole ? shown : [...shown, REST];
}

/** What is said before the editor is closed: of these points, or when they can't be read. */
export const forgets = (points: OpenPoint[] | null): string =>
  points
    ? "These points must still be fixed, and they will not be remembered once the editor is closed:"
    : "Whether anything must still be fixed can't be read. If there are such points, they will not be remembered once the editor is closed.";
