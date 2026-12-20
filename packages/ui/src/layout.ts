import { END, type FlowEdge, type FlowGraph } from "@flow-editor/core";
import { type Tone, toneOfEdge } from "./tones.ts";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export const NODE_WIDTH = 220;
export const NODE_HEIGHT = 66;
export const END_WIDTH = 96;
export const END_HEIGHT = 40;

/** A route leaves its step at its port's dot, this far down from the step's top. */
export const PORT_Y = NODE_HEIGHT + 8;
/** The mark of the routes a step takes back to itself, beside it. */
export const LOOP_SIZE = 34;

/** The space between two rows, at least: room for one row of labels. */
const ROW_GAP = 52;
/** Above the first line of a gap, for the ports; and below the last, for the arrows. */
const ABOVE = 20;
const BELOW = 20;
const TRACK = 10;
/** The space beside a step that its port labels may take. */
const SIDE = 22;
const COLUMN_GAP = 44;

export interface Layout {
  /** Each step's top-left corner and size, plus {@link END} when a route ends the flow. */
  boxes: Map<string, Box>;
  /** The corners of each drawn route, by its place in the graph's edges. */
  routes: Map<number, Point[]>;
  /** The routes that end in the one lane to the end: their corners stop where they join it. */
  merged: Set<number>;
  /** That lane, as lines; the last one goes into the end. Empty when nothing is merged. */
  endLane: Point[][];
  /** The routes each step takes back to itself, which are a mark on it and not a line. */
  loops: Map<string, number[]>;
}

export interface LayoutOptions {
  /** Where a route leaves its step, from the step's left side; the middle when not given. */
  portX?: (edge: number) => number;
  /** The routes a run can take: no other one makes the main path. All when not given. */
  live?: ReadonlySet<FlowEdge>;
}

/** How well a route continues the main path: the good one first, and a failure never. */
const PATH_RANK: Partial<Record<Tone, number>> = { go: 0, way: 1 };

/**
 * Places the steps in rows and columns. Each step's main next step is straight below it: the good
 * path makes the first column, and steps off it stand in columns beside it. Rows follow the
 * routes, so a route forward goes down and only a return goes up. Routes run between the rows and
 * the columns, never over a step. Routes to steps that do not exist are left out.
 */
export function layoutFlow(g: FlowGraph, options: LayoutOptions = {}): Layout {
  const { live } = options;
  const portX = options.portX ?? (() => NODE_WIDTH / 2);
  const at = new Map(g.nodes.map((n, i) => [n.id, i]));
  const routes = new Map<number, Point[]>();
  const loops = new Map<string, number[]>();
  const out = new Map<string, number[]>();
  const toEnd: number[] = [];
  g.edges.forEach((e, i) => {
    if (!at.has(e.from)) return;
    if (e.to === e.from) loops.set(e.from, [...(loops.get(e.from) ?? []), i]);
    else if (e.to === END) toEnd.push(i);
    else if (at.has(e.to)) out.set(e.from, [...(out.get(e.from) ?? []), i]);
  });

  // The routes on from each step, the one that continues the main path best first.
  for (const [from, list] of out) {
    const here = at.get(from)!;
    const rank = (i: number) => {
      const e = g.edges[i]!;
      return live && !live.has(e) ? 9 : (PATH_RANK[toneOfEdge(e)] ?? 5);
    };
    // Of equals, the next one in the list: the order the author wrote them in.
    const far = (i: number) => {
      const d = at.get(g.edges[i]!.to)! - here - 1;
      return d < 0 ? g.nodes.length - d : d;
    };
    list.sort((a, b) => rank(a) - rank(b) || far(a) - far(b));
  }
  const goesOn = (i: number) => {
    const e = g.edges[i]!;
    return (!live || live.has(e)) && PATH_RANK[toneOfEdge(e)] !== undefined;
  };

  const row = rowsOf(g, out, at);
  const { column, columns } = columnsOf(g, out, row, goesOn);
  const boxes = new Map<string, Box>();
  if (!g.nodes.length) return { boxes, routes, merged: new Set(), endLane: [], loops };

  const lastRow = Math.max(...row.values());
  const endRow = lastRow + 1;
  const cells = new Set(g.nodes.map((n) => `${column.get(n.id)}:${row.get(n.id)}`));
  const rowOf = (id: string) => (id === END ? endRow : row.get(id)!);
  const columnOf = (id: string) => (id === END ? 0 : column.get(id)!);
  const clear = (c: number, from: number, to: number) => {
    for (let r = from; r <= to; r++) if (cells.has(`${c}:${r}`)) return false;
    return true;
  };

  // How each route goes: down its own column, down the one of its target, or down (or up) a lane
  // between two columns. `gap` is the place of that lane: before column `gap`.
  interface Way {
    edge: number;
    key: string;
    from: number;
    to: number;
    via: "own" | "target" | "lane";
    gap?: number;
  }
  const first = columns[0]!;
  const ways: Way[] = [];
  /** Roughly where a column is, before its place is known. */
  const about = (c: number) => (c - first) * (NODE_WIDTH + 60);
  const gapAt = (gap: number) => about(gap) - 30;
  const bestGap = (sources: number[], targets: number[], avoid?: number) => {
    let best = first;
    let least = Number.POSITIVE_INFINITY;
    for (let gap = first; gap <= columns.at(-1)! + 1; gap++) {
      const x = gapAt(gap);
      const far = [...sources, ...targets].reduce((sum, p) => sum + Math.abs(p - x), 0);
      const cost = far + (gap === avoid ? 60 : 0);
      if (cost < least || (cost === least && avoid === undefined)) [best, least] = [gap, cost];
    }
    return best;
  };
  const portAt = (i: number) => about(columnOf(g.edges[i]!.from)) + portX(i);
  const centre = (id: string) => about(columnOf(id)) + NODE_WIDTH / 2;

  const merged = new Set<number>();
  const inLane: number[] = [];
  for (const i of toEnd) {
    const e = g.edges[i]!;
    const from = rowOf(e.from);
    // The main path goes to the end by itself; everything else shares the lane.
    const good = toneOfEdge(e) === "go" && columnOf(e.from) === 0;
    if (!good) merged.add(i);
    if (clear(columnOf(e.from), from + 1, lastRow) && (good || from === lastRow)) {
      ways.push({ edge: i, key: END, from, to: endRow, via: "own" });
    } else {
      merged.add(i);
      inLane.push(i);
    }
  }
  const endGap = inLane.length ? bestGap(inLane.map(portAt), [centre(END)]) : undefined;
  for (const i of inLane) {
    const from = rowOf(g.edges[i]!.from);
    ways.push({ edge: i, key: END, from, to: endRow, via: "lane", gap: endGap! });
  }
  for (const i of [...out.values()].flat()) {
    const e = g.edges[i]!;
    const [from, to] = [rowOf(e.from), rowOf(e.to)];
    // Routes of one meaning to one step become one line on their way.
    const key = `${e.to}|${toneOfEdge(e)}`;
    if (to > from && clear(columnOf(e.from), from + 1, to - 1)) {
      ways.push({ edge: i, key, from, to, via: "own" });
    } else if (to > from && clear(columnOf(e.to), from + 1, to - 1)) {
      ways.push({ edge: i, key, from, to, via: "target" });
    } else {
      const gap = bestGap([portAt(i)], [centre(e.to)], endGap);
      ways.push({ edge: i, key, from, to, via: "lane", gap });
    }
  }

  // The lanes of each space between columns, the shortest nearest to the steps.
  const lanes = new Map<string, { gap: number; from: number; to: number; track: number }>();
  for (const w of ways) {
    if (w.via !== "lane") continue;
    const id = `${w.gap}/${w.key}`;
    const [a, b] = [Math.min(w.from, w.to - 1), Math.max(w.from, w.to - 1)];
    const lane = lanes.get(id);
    if (lane) {
      lane.from = Math.min(lane.from, a);
      lane.to = Math.max(lane.to, b);
    } else lanes.set(id, { gap: w.gap!, from: a, to: b, track: 0 });
  }
  const tracks = new Map<number, number>();
  for (let gap = first; gap <= columns.at(-1)! + 1; gap++) {
    const here = [...lanes.values()].filter((l) => l.gap === gap);
    tracks.set(gap, assign(here));
  }
  const left = new Map<number, number>();
  const gapStart = new Map<number, number>();
  let x = 0;
  for (let c = first; c <= columns.at(-1)! + 1; c++) {
    const marks = [...loops.keys()].some((id) => columnOf(id) === c - 1);
    const n = tracks.get(c)!;
    const outer = c === first || c > columns.at(-1)!;
    const before = c === first ? 0 : SIDE + (marks ? LOOP_SIZE : 0);
    const lanesWide = n ? (n - 1) * TRACK : 0;
    gapStart.set(c, x + before);
    x += Math.max(outer ? 0 : COLUMN_GAP, before + lanesWide + (n || !outer ? SIDE : 0));
    left.set(c, x);
    x += NODE_WIDTH;
  }
  const laneX = (w: Way) => {
    const lane = lanes.get(`${w.gap}/${w.key}`)!;
    const n = tracks.get(lane.gap)!;
    // Before the first column, the nearest lane is the last one.
    const track = lane.gap === first ? n - 1 - lane.track : lane.track;
    return gapStart.get(lane.gap)! + track * TRACK;
  };
  const middle = (id: string) => left.get(columnOf(id))! + NODE_WIDTH / 2;

  // The level lines in each space between rows: under the ports those that leave for a lane, and
  // over the arrows those that arrive.
  interface Level {
    from: number;
    to: number;
    track: number;
    /** To the right, the rightmost port's line is the highest, and to the left the leftmost's. */
    order: number;
  }
  const leaving = new Map<string, Level>();
  const arriving = new Map<string, Level>();
  const levelOf = (m: Map<string, Level>, id: string, a: number, b: number, order: number) => {
    const l = m.get(id);
    if (l) {
      l.from = Math.min(l.from, a, b);
      l.to = Math.max(l.to, a, b);
      l.order = Math.min(l.order, order);
    } else m.set(id, { from: Math.min(a, b), to: Math.max(a, b), track: 0, order });
  };
  const leaveKey = (w: Way) => `${w.from}/${g.edges[w.edge]!.from}/${w.key}/${w.gap ?? ""}`;
  const arriveKey = (w: Way) => `${w.to - 1}/${w.key}`;
  for (const w of ways) {
    const e = g.edges[w.edge]!;
    const from = left.get(columnOf(e.from))! + portX(w.edge);
    const to = middle(e.to);
    const across = w.via === "own" ? undefined : w.via === "target" ? to : laneX(w);
    if (across !== undefined) {
      levelOf(leaving, leaveKey(w), from, across, across > from ? -from : from);
    }
    if (w.via !== "target") levelOf(arriving, arriveKey(w), across ?? from, to, 0);
  }
  const rowHeight = (r: number) => (r === endRow ? END_HEIGHT : NODE_HEIGHT);
  const top = new Map<number, number>();
  const counts = new Map<number, { up: number; down: number }>();
  let y = 0;
  for (let r = -1; r <= endRow; r++) {
    const of = (m: Map<string, Level>) =>
      [...m].filter(([id]) => id.startsWith(`${r}/`)).map(([, l]) => l);
    const up = assign(of(leaving));
    const down = assign(of(arriving));
    counts.set(r, { up, down });
    if (r >= 0) {
      top.set(r, y);
      y += rowHeight(r);
    }
    const lines = up + down;
    if (r >= 0) y += Math.max(ROW_GAP, ABOVE + BELOW + Math.max(0, lines - 1) * TRACK);
    else if (lines) y += BELOW + lines * TRACK;
  }
  const leaveY = (w: Way) =>
    top.get(w.from)! + rowHeight(w.from) + ABOVE + leaving.get(leaveKey(w))!.track * TRACK;
  const arriveY = (w: Way) => top.get(w.to)! - BELOW - arriving.get(arriveKey(w))!.track * TRACK;

  for (const n of g.nodes) {
    boxes.set(n.id, {
      x: left.get(column.get(n.id)!)!,
      y: top.get(row.get(n.id)!)!,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
    });
  }
  if (toEnd.length) {
    boxes.set(END, {
      x: middle(END) - END_WIDTH / 2,
      y: top.get(endRow)!,
      width: END_WIDTH,
      height: END_HEIGHT,
    });
  }

  for (const w of ways) {
    const e = g.edges[w.edge]!;
    const from = boxes.get(e.from)!;
    const start = { x: from.x + portX(w.edge), y: from.y + PORT_Y };
    const to = { x: middle(e.to), y: top.get(w.to)! };
    const corners: Point[] = [start];
    if (w.via !== "own") {
      const down = leaveY(w);
      const across = w.via === "target" ? to.x : laneX(w);
      corners.push({ x: start.x, y: down }, { x: across, y: down });
    }
    if (w.via !== "target" && !(w.via === "lane" && merged.has(w.edge))) {
      const last = corners.at(-1)!;
      const level = arriveY(w);
      corners.push({ x: last.x, y: level });
      if (!merged.has(w.edge)) corners.push({ x: to.x, y: level });
    }
    if (!merged.has(w.edge)) corners.push(to);
    routes.set(w.edge, tidy(corners));
  }

  // The lane to the end: down beside the steps, along the last gap, and in.
  const endLane: Point[][] = [];
  const joined = ways.filter((w) => merged.has(w.edge));
  if (joined.length) {
    const level = arriveY(joined[0]!);
    const end = { x: middle(END), y: top.get(endRow)! };
    const ends = joined.map((w) => (w.via === "lane" ? laneX(w) : routes.get(w.edge)!.at(-1)!.x));
    const lane = joined.filter((w) => w.via === "lane");
    if (lane.length) {
      const highest = Math.min(...lane.map(leaveY));
      const at = laneX(lane[0]!);
      endLane.push([
        { x: at, y: highest },
        { x: at, y: level },
      ]);
    }
    const [least, most] = [Math.min(...ends), Math.max(...ends)];
    const along = (far: number) => [
      { x: far, y: level },
      { x: end.x, y: level },
    ];
    if (least < end.x) endLane.push(along(least));
    if (most > end.x) endLane.push(along(most));
    endLane.push([{ x: end.x, y: level }, end]);
  }
  return { boxes, routes, merged, endLane, loops };
}

/** The steps' places alone. */
export const layoutGraph = (g: FlowGraph): Map<string, Box> => layoutFlow(g).boxes;

/** The corners without those on a straight line. */
function tidy(corners: Point[]): Point[] {
  return corners.filter((c, i) => {
    const [a, b] = [corners[i - 1], corners[i + 1]];
    if (a && a.x === c.x && a.y === c.y) return false;
    return !a || !b || !((a.x === c.x && c.x === b.x) || (a.y === c.y && c.y === b.y));
  });
}

/** Gives lines that would lie on each other their own tracks, in order; how many it takes. */
function assign(lines: { from: number; to: number; track: number; order?: number }[]): number {
  const sorted = [...lines].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || a.to - a.from - (b.to - b.from) || a.from - b.from,
  );
  const taken: { from: number; to: number }[][] = [];
  for (const l of sorted) {
    let track = taken.findIndex((t) => t.every((o) => l.to < o.from || o.to < l.from));
    if (track < 0) track = taken.push([]) - 1;
    taken[track]!.push(l);
    l.track = track;
  }
  return taken.length;
}

/**
 * Each step's row: below every step that leads to it, leaving out the routes that go back. A step
 * that nothing leads to starts beside the one after which it is listed.
 */
function rowsOf(
  g: FlowGraph,
  out: ReadonlyMap<string, number[]>,
  at: ReadonlyMap<string, number>,
): Map<string, number> {
  const row = new Map<string, number>();
  const roots = [
    ...(g.entry !== null && at.has(g.entry) ? [g.entry] : []),
    ...g.nodes.map((n) => n.id),
  ];
  for (const root of roots) {
    if (row.has(root)) continue;
    // Depth first, the main path before the rest, without recursion: a flow can be long.
    const order: string[] = [];
    const open = new Set<string>();
    const done = new Set<string>();
    const back = new Set<number>();
    const stack = [{ id: root, next: 0 }];
    open.add(root);
    while (stack.length) {
      const top = stack[stack.length - 1]!;
      const edge = out.get(top.id)?.[top.next++];
      if (edge === undefined) {
        stack.pop();
        open.delete(top.id);
        done.add(top.id);
        order.push(top.id);
        continue;
      }
      const to = g.edges[edge]!.to;
      if (open.has(to)) back.add(edge);
      else if (!done.has(to) && !row.has(to)) {
        open.add(to);
        stack.push({ id: to, next: 0 });
      }
    }
    const before = g.nodes[at.get(root)! - 1];
    const start = row.size && before ? (row.get(before.id) ?? -1) + 1 : 0;
    const placed = new Map<string, number>([[root, start]]);
    for (const id of order.reverse()) {
      const r = placed.get(id)!;
      for (const i of out.get(id) ?? []) {
        const to = g.edges[i]!.to;
        // A step placed already stays where it is.
        if (back.has(i) || row.has(to)) continue;
        placed.set(to, Math.max(placed.get(to) ?? 0, r + 1));
      }
    }
    for (const [id, r] of placed) row.set(id, r);
  }
  return row;
}

/** Each step's column: 0 for the main path, and the nearest free one for a path beside it. */
function columnsOf(
  g: FlowGraph,
  out: ReadonlyMap<string, number[]>,
  row: ReadonlyMap<string, number>,
  goesOn: (edge: number) => boolean,
): { column: Map<string, number>; columns: number[] } {
  const column = new Map<string, number>();
  const taken = new Set<string>();
  const rest = g.nodes.map((n) => n.id).sort((a, b) => row.get(a)! - row.get(b)!);
  const heads = [...(g.entry !== null && row.has(g.entry) ? [g.entry] : rest.slice(0, 1)), ...rest];
  const parents = new Map<string, string>();
  for (const [from, list] of out) {
    for (const i of list) {
      const to = g.edges[i]!.to;
      const now = parents.get(to);
      // The nearest step above it.
      if (row.get(from)! < row.get(to)! && (!now || row.get(from)! > row.get(now)!)) {
        parents.set(to, from);
      }
    }
  }
  for (const head of heads) {
    if (column.has(head)) continue;
    const path = [head];
    for (;;) {
      const here = path[path.length - 1]!;
      const next = (out.get(here) ?? []).find((i) => {
        const to = g.edges[i]!.to;
        return goesOn(i) && !column.has(to) && row.get(to)! > row.get(here)!;
      });
      if (next === undefined) break;
      path.push(g.edges[next]!.to);
    }
    const [from, to] = [row.get(head)!, row.get(path[path.length - 1]!)!];
    const free = (c: number) => {
      for (let r = from; r <= to; r++) if (taken.has(`${c}:${r}`)) return false;
      return true;
    };
    let c = 0;
    if (column.size) {
      const base = column.get(parents.get(head) ?? "") ?? 0;
      for (let d = 1; ; d++) {
        const found = [base + d, base - d].find((x) => x !== 0 && free(x));
        if (found === undefined) continue;
        c = found;
        break;
      }
    }
    for (const id of path) column.set(id, c);
    for (let r = from; r <= to; r++) taken.add(`${c}:${r}`);
  }
  const used = [0, ...column.values()];
  const [least, most] = [Math.min(...used), Math.max(...used)];
  return { column, columns: Array.from({ length: most - least + 1 }, (_, i) => least + i) };
}
