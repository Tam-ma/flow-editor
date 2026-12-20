import type { EdgeKind } from "@flow-editor/core";
import { type Box, LOOP_SIZE, NODE_HEIGHT, NODE_WIDTH, PORT_Y, type Point } from "./layout.ts";
import { cutTo, textWidth } from "./measure.ts";

// The graph's geometry, in the flow's own units unless it says "on screen". It is worked out
// here rather than measured, so labels can grow against the zoom without moving any port.

export type Rect = Box;

/** Sizes in pixels: at zoom 1, and the least on screen at any zoom. */
export const PORT_FONT = 10;
const PORT_FONT_MIN = 10;
export const ROUTE_FONT = 11;
const ROUTE_FONT_MIN = 10.5;
const TITLE_FONT = 13;
const TITLE_FONT_MIN = 11.5;
const SUB_FONT = 11.5;
const SUB_FONT_MIN = 10.5;
const PORT_SIZE = 8;
const PORT_GAP = 4;
/** How far a step's port labels may reach past its sides, half the space between steps. */
const REACH = 18;

export const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

export interface View {
  x: number;
  y: number;
  zoom: number;
}

/** The view that shows every box in the pane, `pad` clear of its edges; never enlarged. */
export function fitWhole(boxes: Rect[], width: number, height: number, pad: number): View {
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const w = Math.max(...boxes.map((b) => b.x + b.width)) - left;
  const h = Math.max(...boxes.map((b) => b.y + b.height)) - top;
  const room = (size: number) => Math.max(1, size - 2 * pad);
  const zoom = Math.min(1, room(width) / w, room(height) / h);
  return {
    x: (width - w * zoom) / 2 - left * zoom,
    y: (height - h * zoom) / 2 - top * zoom,
    zoom,
  };
}

/** The least room around a flow that only just fits; below it, for the row of labels at its end. */
const PAD_MIN = 6;
const PAD_BELOW = 18;

/**
 * The view a flow opens with: the whole of it, as {@link fitWhole} has it, as long as its steps
 * show their names. A flow too large for that shows its `start`, at the least zoom that does.
 */
export function fitReadable(
  boxes: Rect[],
  start: Rect,
  width: number,
  height: number,
  pad: number,
): { view: View; whole: boolean } {
  const whole = fitWhole(boxes, width, height, pad);
  if (whole.zoom >= NAME_ZOOM) return { view: whole, whole: true };
  const tight = fitWhole(boxes, width, height - (PAD_BELOW - PAD_MIN), PAD_MIN);
  if (tight.zoom >= NAME_ZOOM) return { view: tight, whole: true };
  const zoom = NAME_ZOOM;
  const along = (from: number, to: number, first: number, room: number) => {
    const size = (to - from) * zoom;
    if (size + 2 * pad <= room) return (room - size) / 2 - from * zoom;
    // `first` in the middle, but no empty space beside the flow.
    return Math.min(pad - from * zoom, Math.max(room - pad - to * zoom, room / 2 - first * zoom));
  };
  const x = along(
    Math.min(...boxes.map((b) => b.x)),
    Math.max(...boxes.map((b) => b.x + b.width)),
    start.x + start.width / 2,
    width,
  );
  const y = along(
    Math.min(...boxes.map((b) => b.y)),
    Math.max(...boxes.map((b) => b.y + b.height)),
    start.y + start.height / 2,
    height,
  );
  return { view: { x, y, zoom }, whole: false };
}

/**
 * The view moved as little as it takes to bring a box into the pane, `pad` clear of its edges
 * where there is room. The same view when the box is in the pane already.
 */
export function keepInside(v: View, box: Rect, width: number, height: number, pad: number): View {
  const along = (at: number, from: number, size: number, room: number) => {
    const start = from * v.zoom + at;
    const length = size * v.zoom;
    if (start >= 0 && start + length <= room) return at;
    if (length + 2 * pad > room) return (room - length) / 2 - from * v.zoom;
    return at + (start < 0 ? pad - start : room - pad - (start + length));
  };
  return {
    x: along(v.x, box.x, box.width, width),
    y: along(v.y, box.y, box.height, height),
    zoom: v.zoom,
  };
}

/** Whether the whole of a box is in the pane, at least `clear` pixels from its edges. */
export const isInside = (v: View, box: Rect, width: number, height: number, clear = 0) => {
  const [x, y] = [box.x * v.zoom + v.x, box.y * v.zoom + v.y];
  return (
    x >= clear &&
    y >= clear &&
    x + box.width * v.zoom <= width - clear &&
    y + box.height * v.zoom <= height - clear
  );
};

export interface Port {
  handle: string;
  kind: EdgeKind;
  /** The whole label, and the text shown. */
  label: string;
  text: string;
  /** The centre, from the step's left side. */
  x: number;
  /** How far the nearest port of the step is; infinite when there is no other. */
  room: number;
}

/** The space a port's label takes around its words: its padding and its border. */
const LABEL_EDGE = 10;
const PORT_TEXT_WIDTH = 84;

const widthOf = (text: string, k: number) => Math.ceil(textWidth(text, PORT_FONT * k)) + LABEL_EDGE;

/** A step's ports, spread across its bottom edge. They stay put at every zoom. */
export function portsOf(
  slots: readonly { handle: string; kind: EdgeKind; label: string }[],
): Port[] {
  const n = slots.length;
  const texts = slots.map((s) => cutTo(s.label, PORT_TEXT_WIDTH, PORT_FONT));
  const widths = texts.map((t) => widthOf(t, 1));
  const total = widths.reduce((a, b) => a + b, 0);
  const packed = total + PORT_GAP * (n - 1);
  const even = packed > NODE_WIDTH + 2 * REACH;
  const gap = packed > NODE_WIDTH ? PORT_GAP : (NODE_WIDTH - total) / n;
  let at = (NODE_WIDTH - total - gap * (n - 1)) / 2;
  const xs = widths.map((width, i) => {
    const x = even ? (NODE_WIDTH * (i + 0.5)) / n : at + width / 2;
    at += width + gap;
    return x;
  });
  return slots.map((s, i) => ({
    handle: s.handle,
    kind: s.kind,
    label: s.label,
    text: texts[i]!,
    x: xs[i]!,
    room: Math.min(
      i > 0 ? xs[i]! - xs[i - 1]! : Number.POSITIVE_INFINITY,
      i < n - 1 ? xs[i + 1]! - xs[i]! : Number.POSITIVE_INFINITY,
    ),
  }));
}

/** How much a label is enlarged in the flow's units so that it stays readable on screen. */
const scaleFor = (font: number, min: number, zoom: number) => Math.max(1, min / (font * zoom));
export const portLabelScale = (zoom: number) => scaleFor(PORT_FONT, PORT_FONT_MIN, zoom);

/** The area a port is pressed in, on screen: as wide as is easy, and the least that is usable. */
const HIT = 18;
const HIT_MIN = 8;

export interface PortArea {
  /** The sizes of the dot and of the area around it, in the flow's units. */
  dot: number;
  hit: number;
  /** The area is large enough on screen to drag from. When not, the person zooms in. */
  usable: boolean;
}

/** What a port takes at a zoom. Never more than halfway to the next, so none covers another. */
export function portArea(p: Port, zoom: number): PortArea {
  const hit = Math.min(HIT / zoom, p.room);
  return {
    dot: Math.min(PORT_SIZE * Math.max(1, 1 / zoom), p.room * 0.8),
    hit,
    usable: hit * zoom >= HIT_MIN,
  };
}

/** Where port labels end, from the step's top: they grow upwards from here. */
const PORT_LABEL_BOTTOM = NODE_HEIGHT + 4;
/** A label's line and its border. */
const labelHeight = (k: number) => PORT_FONT * 1.35 * k + 2;

/** Whether a step's port labels, kept readable, have room beside each other at a zoom. */
function labelsFitAcross(ports: readonly Port[], zoom: number): boolean {
  const k = portLabelScale(zoom);
  const half = ports.map((p) => widthOf(p.text, k) / 2);
  return ports.every((p, i) => {
    const next = ports[i + 1];
    return (
      p.x - half[i]! >= -REACH &&
      p.x + half[i]! <= NODE_WIDTH + REACH &&
      (!next || next.x - p.x >= half[i]! + half[i + 1]! + 1)
    );
  });
}

/** A step's inside: its border and padding above, and the line naming its kind. */
const TOP = 6;
const KIND_LINE = 16;
const LINE = 1.3;
/** Below these zooms a step has no line naming its kind, and then no words at all. */
const FULL_ZOOM = 0.9;
const NAME_ZOOM = 0.27;
/** Below this zoom the name has no room to share with the mark of its kind. */
const MARK_ZOOM = 0.42;

/**
 * What a step shows, less as it gets smaller: everything; its name with what fits beside it;
 * its name only; then a plain shape that says its name on hover and focus.
 */
export interface StepView {
  detail: "full" | "compact" | "name" | "shape";
  subtitle: boolean;
  /** The mark of its kind and the count of its issues stand beside the name. */
  mark: boolean;
  /** The ports show their labels, rather than dots only. */
  labels: boolean;
  /** Font sizes, so that what shows is readable on screen. */
  title: number;
  sub: number;
}

/** What a step shows at a zoom, so that its words are readable and clear of each other. */
export function stepView(ports: readonly Port[], zoom: number): StepView {
  const title = TITLE_FONT * scaleFor(TITLE_FONT, TITLE_FONT_MIN, zoom);
  const sub = SUB_FONT * scaleFor(SUB_FONT, SUB_FONT_MIN, zoom);
  const mark = zoom >= MARK_ZOOM;
  const none = { subtitle: false, mark, labels: false, title, sub };
  if (zoom < NAME_ZOOM) return { detail: "shape", ...none };
  const over = PORT_LABEL_BOTTOM - labelHeight(portLabelScale(zoom));
  const labels =
    ports.length > 0 && labelsFitAcross(ports, zoom) && TOP + title * LINE <= Math.min(over, 64);
  const room = labels ? over : NODE_HEIGHT - 2;
  const both = (title + sub) * LINE;
  if (zoom >= FULL_ZOOM && TOP + KIND_LINE + both <= room) {
    return { detail: "full", subtitle: true, mark: false, labels, title, sub };
  }
  const subtitle = TOP + both <= room;
  if (!labels && !subtitle) return { detail: "name", ...none };
  return { detail: "compact", subtitle, mark, labels, title, sub };
}

/** What a step's ports cover: their dots, and their labels when shown. */
export function portRects(step: Rect, ports: readonly Port[], zoom: number): Rect[] {
  const k = portLabelScale(zoom);
  const { labels } = stepView(ports, zoom);
  return ports.flatMap((p) => {
    const { dot } = portArea(p, zoom);
    const width = widthOf(p.text, k);
    return [
      { x: step.x + p.x - dot / 2, y: step.y + PORT_Y - dot / 2, width: dot, height: dot },
      ...(labels
        ? [
            {
              x: step.x + p.x - width / 2,
              y: step.y + PORT_LABEL_BOTTOM - labelHeight(k),
              width,
              height: labelHeight(k),
            },
          ]
        : []),
    ];
  });
}

/** The width of a port's label at a zoom, in the flow's units. */
export const portLabelWidth = (p: Port, zoom: number) => widthOf(p.text, portLabelScale(zoom));

export interface RouteLabel {
  id: string;
  text: string;
  /** Places along the route, the best first. */
  at: { x: number; y: number }[];
}

export interface PlacedLabel {
  /** The centre, and the size it takes. */
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  font: number;
}

/**
 * Places route labels so that none covers a step, a port or another label: at another place on
 * its route, or shortened, if it must. One with no room is left out; its port and its route
 * still give it whole on hover and focus.
 */
export function placeLabels(
  routes: readonly RouteLabel[],
  obstacles: readonly Rect[],
  zoom: number,
): Map<string, PlacedLabel> {
  const k = scaleFor(ROUTE_FONT, ROUTE_FONT_MIN, zoom);
  const taken = [...obstacles];
  const placed = new Map<string, PlacedLabel>();
  const place = (r: RouteLabel) => {
    for (const text of new Set([170, 78].map((w) => cutTo(r.text, w * k, ROUTE_FONT * k)))) {
      const width = Math.ceil(textWidth(text, ROUTE_FONT * k)) + 10 * k;
      const height = 16 * k;
      for (const { x, y } of r.at) {
        const rect = { x: x - width / 2, y: y - height / 2, width, height };
        if (taken.some((t) => overlap(rect, t))) continue;
        taken.push(rect);
        placed.set(r.id, { x, y, width, height, text, font: ROUTE_FONT * k });
        return;
      }
    }
  };
  for (const r of routes) place(r);
  return placed;
}

/** The mark of a step's routes back to itself: beside it, level with its middle. */
export function loopRect(step: Rect, zoom: number): Rect {
  const size = Math.min(LOOP_SIZE, 16 / zoom);
  const x = step.x + step.width + 4;
  return { x, y: step.y + (step.height - size) / 2, width: size, height: size };
}

/**
 * Where a label may stand along a route, the best first: in the gaps between rows that the route
 * crosses or runs along, nearest to where it starts, then on its long lines.
 */
export function labelPlaces(
  corners: readonly Point[],
  rows: readonly Rect[],
  zoom: number,
): Point[] {
  const gaps = [...new Map(rows.map((r) => [r.y, r.height]))].sort((a, b) => a[0] - b[0]);
  const dot = 4 * Math.max(1, 1 / zoom);
  // Between the ports above and the steps below.
  const middles = gaps.flatMap(([y, height], i) => {
    const next = gaps[i + 1];
    return next ? [{ from: y + height, to: next[0], at: (y + PORT_Y + dot + next[0]) / 2 }] : [];
  });
  const out: Point[] = [];
  corners.slice(1).forEach((b, i) => {
    const a = corners[i]!;
    if (a.y === b.y) {
      const gap = middles.find((m) => a.y >= m.from && a.y <= m.to);
      const y = gap?.at ?? a.y;
      const width = b.x - a.x;
      for (const part of [0.5, 0.25, 0.75, 1]) out.push({ x: a.x + width * part, y });
    } else {
      const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
      const crossed = middles.filter((m) => m.to >= top && m.from <= bottom);
      for (const m of b.y > a.y ? crossed : crossed.reverse()) out.push({ x: a.x, y: m.at });
    }
  });
  return out;
}

/**
 * Places beside a box, between two sides, then in a row right below it: the room kept around a
 * fitted flow is enough for that row. The nearest first.
 */
export function placesAround(box: Rect, left: number, right: number, zoom: number): Point[] {
  const middle = box.x + box.width / 2;
  const row = (y: number, from: number) => {
    const out: Point[] = [];
    for (let d = from; d < right - left; d += 8)
      for (const x of new Set([middle + d, middle - d]))
        if (x > left && x < right) out.push({ x, y });
    return out;
  };
  const height = 16 * scaleFor(ROUTE_FONT, ROUTE_FONT_MIN, zoom);
  return [
    ...row(box.y + box.height / 2, box.width / 2),
    ...row(box.y + box.height + 2 / zoom + height / 2, 0),
  ];
}

/** How round a route's corners are. */
const ROUND = 6;

/** An SVG path along corners, rounded. */
export function roundedPath(corners: readonly Point[]): string {
  const [start, ...rest] = corners;
  if (!start) return "";
  let d = `M${start.x},${start.y}`;
  let was = start;
  rest.forEach((c, i) => {
    const next = rest[i + 1];
    if (!next) {
      d += `L${c.x},${c.y}`;
      return;
    }
    const toward = (p: Point) => {
      const length = Math.hypot(p.x - c.x, p.y - c.y) || 1;
      const r = Math.min(ROUND, length / 2) / length;
      return `${c.x + (p.x - c.x) * r},${c.y + (p.y - c.y) * r}`;
    };
    d += `L${toward(was)}Q${c.x},${c.y} ${toward(next)}`;
    was = c;
  });
  return d;
}
