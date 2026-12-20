/** Two texts compared line by line. */

export interface TextLine {
  n: number;
  text: string;
}

export type TextBlock =
  | { type: "same"; lines: { before: number; after: number; text: string }[] }
  | {
      type: "change";
      before: TextLine[];
      after: TextLine[];
      /** Only the white space between values differs. */
      formatting: boolean;
    };

export interface TextDiff {
  blocks: TextBlock[];
  added: number;
  removed: number;
  /** The line endings or the byte-order mark differ, which no line shows. */
  endings: boolean;
}

/** The most edits looked for between two lines that are the same in both: above it, all changed. */
const MOST_EDITS = 1500;

const linesOf = (text: string) =>
  text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");

/** JSON text without the white space between its values. */
const squeezed = (lines: readonly TextLine[]) =>
  lines
    .map((l) => l.text)
    .join("\n")
    .replace(/("(?:[^"\\]|\\.)*")|\s+/g, (_, text: string | undefined) => text ?? "");

/**
 * The pairs of equal lines of a shortest edit between two stretches (Myers), or none when they
 * have too little in common to be worth it.
 */
function shortestEdit(
  a: readonly number[],
  b: readonly number[],
  found: (i: number, j: number) => void,
): void {
  const [n, m] = [a.length, b.length];
  const limit = Math.min(n + m, MOST_EDITS);
  const size = 2 * limit + 3;
  const origin = limit + 1;
  const furthest = new Int32Array(size);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= limit; d++) {
    trace.push(furthest.slice(origin - d - 1, origin + d + 2));
    for (let k = -d; k <= d; k += 2) {
      const down =
        k === -d ||
        (k !== d && (furthest[origin + k - 1] as number) < (furthest[origin + k + 1] as number));
      let x = down
        ? (furthest[origin + k + 1] as number)
        : (furthest[origin + k - 1] as number) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      furthest[origin + k] = x;
      if (x < n || y < m) continue;
      // Back along the way it came.
      for (let back = d; back >= 0; back--) {
        const row = trace[back] as Int32Array;
        const at = (q: number) => row[q + back + 1] as number;
        const q = x - y;
        const from =
          back === 0 ? 0 : q === -back || (q !== back && at(q - 1) < at(q + 1)) ? q + 1 : q - 1;
        const px = back === 0 ? 0 : at(from);
        const py = back === 0 ? 0 : px - from;
        const start = back === 0 ? 0 : from === q + 1 ? px : px + 1;
        while (x > start && y > 0 && x > px && y > py) {
          x--;
          y--;
          found(x, y);
        }
        x = px;
        y = py;
      }
      return;
    }
  }
}

/** Which line of `b` each line of `a` stays as, or -1. */
function match(a: readonly number[], b: readonly number[]): Int32Array {
  const out = new Int32Array(a.length).fill(-1);
  /** Between `from` and `to` of both: the ends they share, then lines that are in each once. */
  const visit = (a0: number, a1: number, b0: number, b1: number): void => {
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out[a0++] = b0++;
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) out[--a1] = --b1;
    if (a0 === a1 || b0 === b1) return;
    const anchors = uniquePairs(a, a0, a1, b, b0, b1);
    if (!anchors.length) {
      shortestEdit(a.slice(a0, a1), b.slice(b0, b1), (i, j) => {
        out[a0 + i] = b0 + j;
      });
      return;
    }
    let [i, j] = [a0, b0];
    for (const [x, y] of anchors) {
      visit(i, x, j, y);
      out[x] = y;
      [i, j] = [x + 1, y + 1];
    }
    visit(i, a1, j, b1);
  };
  visit(0, a.length, 0, b.length);
  return out;
}

/** The lines that both stretches have just once, as the longest run in the order of both. */
function uniquePairs(
  a: readonly number[],
  a0: number,
  a1: number,
  b: readonly number[],
  b0: number,
  b1: number,
): [number, number][] {
  const places = (l: readonly number[], from: number, to: number) => {
    const m = new Map<number, number>();
    for (let i = from; i < to; i++) m.set(l[i] as number, m.has(l[i] as number) ? -1 : i);
    return m;
  };
  const inB = places(b, b0, b1);
  const pairs: [number, number][] = [];
  for (const [line, i] of places(a, a0, a1)) {
    const j = inB.get(line);
    if (i >= 0 && j !== undefined && j >= 0) pairs.push([i, j]);
  }
  const ends: number[] = [];
  const before = pairs.map(() => -1);
  pairs.forEach(([, j], i) => {
    let [lo, hi] = [0, ends.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((pairs[ends[mid] as number] as [number, number])[1] < j) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) before[i] = ends[lo - 1] as number;
    ends[lo] = i;
  });
  const run: [number, number][] = [];
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i] as number) {
    run.push(pairs[i] as [number, number]);
  }
  return run.reverse();
}

export function diffText(before: string, after: string): TextDiff {
  const [a, b] = [linesOf(before), linesOf(after)];
  const ids = new Map<string, number>();
  const number = (line: string) => {
    const id = ids.get(line) ?? ids.size;
    ids.set(line, id);
    return id;
  };
  const kept = match(a.map(number), b.map(number));
  const blocks: TextBlock[] = [];
  let [added, removed] = [0, 0];
  const change = (from: TextLine[], to: TextLine[]) => {
    if (!from.length && !to.length) return;
    added += to.length;
    removed += from.length;
    const formatting = squeezed(from) === squeezed(to);
    blocks.push({ type: "change", before: from, after: to, formatting });
  };
  const some = (l: readonly string[], from: number, to: number): TextLine[] =>
    l.slice(from, to).map((text, k) => ({ n: from + k + 1, text }));
  let [i, j] = [0, 0];
  a.forEach((text, x) => {
    const y = kept[x] as number;
    if (y < 0) return;
    change(some(a, i, x), some(b, j, y));
    const last = blocks.at(-1);
    const line = { before: x + 1, after: y + 1, text };
    if (last?.type === "same") last.lines.push(line);
    else blocks.push({ type: "same", lines: [line] });
    [i, j] = [x + 1, y + 1];
  });
  change(some(a, i, a.length), some(b, j, b.length));
  return { blocks, added, removed, endings: !added && !removed && before !== after };
}

const isLow = (s: string, i: number) => {
  const c = s.charCodeAt(i);
  return c >= 0xdc00 && c <= 0xdfff;
};

/** The part of a line that changed: from `start` to `before` in the one, and to `after` in the other. */
export function insideLine(a: string, b: string): { start: number; before: number; after: number } {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  if (start > 0 && (isLow(a, start) || isLow(b, start))) start--;
  let end = 0;
  const most = Math.min(a.length, b.length) - start;
  while (end < most && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  if (end > 0 && (isLow(a, a.length - end) || isLow(b, b.length - end))) end--;
  return { start, before: a.length - end, after: b.length - end };
}
