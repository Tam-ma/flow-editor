import type { EdgeKind } from "@flow-editor/core";
import { type Box, NODE_HEIGHT, NODE_WIDTH } from "./layout.ts";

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
/** Below this zoom a step shows its title without the line naming its kind. */
const FULL_ZOOM = 0.9;

/** A port's dot, centred this far down from the step's top. */
export const PORT_Y = NODE_HEIGHT + 8;
const PORT_SIZE = 8;
const PORT_GAP = 4;
/** How far a step's port labels may reach past its sides, half the space between steps. */
const REACH = 18;

export const shorten = (s: string, n: number) =>
  s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;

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

export interface Port {
  handle: string;
  kind: EdgeKind;
  /** The whole label, and the text shown. */
  label: string;
  text: string;
  /** The centre, from the step's left side. */
  x: number;
  /** The label's width at zoom 1. */
  width: number;
}

/** A step's ports, spread across its bottom edge. They stay put at every zoom. */
export function portsOf(
  slots: readonly { handle: string; kind: EdgeKind; label: string }[],
): Port[] {
  const n = slots.length;
  const texts = slots.map((s) => shorten(s.label, 14));
  const widths = texts.map((t) => t.length * 5.7 + 10);
  const total = widths.reduce((a, b) => a + b, 0);
  const packed = total + PORT_GAP * (n - 1);
  const even = packed > NODE_WIDTH + 2 * REACH;
  const gap = packed > NODE_WIDTH ? PORT_GAP : (NODE_WIDTH - total) / n;
  let at = (NODE_WIDTH - total - gap * (n - 1)) / 2;
  return slots.map((s, i) => {
    const width = widths[i]!;
    const x = even ? (NODE_WIDTH * (i + 0.5)) / n : at + width / 2;
    at += width + gap;
    return { handle: s.handle, kind: s.kind, label: s.label, text: texts[i]!, x, width };
  });
}

/** How much a label is enlarged in the flow's units so that it stays readable on screen. */
const scaleFor = (font: number, min: number, zoom: number) => Math.max(1, min / (font * zoom));
export const portLabelScale = (zoom: number) => scaleFor(PORT_FONT, PORT_FONT_MIN, zoom);

/** Whether a step's port labels have room at a zoom. When not, the ports show without them. */
export function portLabelsFit(ports: readonly Port[], zoom: number): boolean {
  const k = portLabelScale(zoom);
  return ports.every((p, i) => {
    const half = (p.width * k) / 2;
    const next = ports[i + 1];
    return (
      p.x - half >= -REACH &&
      p.x + half <= NODE_WIDTH + REACH &&
      (!next || next.x - p.x >= half + (next.width * k) / 2 + 1)
    );
  });
}

const PORT_LABEL_HEIGHT = 15;
/** Where port labels end, from the step's top: they grow upwards from here. */
export const PORT_LABEL_BOTTOM = NODE_HEIGHT + 4;

/** What a step's ports cover: their dots, and their labels when shown. */
export function portRects(step: Rect, ports: readonly Port[], zoom: number): Rect[] {
  const dot = PORT_SIZE * Math.max(1, 1 / zoom);
  const k = portLabelScale(zoom);
  const labels = portLabelsFit(ports, zoom);
  return ports.flatMap((p) => [
    { x: step.x + p.x - dot / 2, y: step.y + PORT_Y - dot / 2, width: dot, height: dot },
    ...(labels
      ? [
          {
            x: step.x + p.x - (p.width * k) / 2,
            y: step.y + PORT_LABEL_BOTTOM - PORT_LABEL_HEIGHT * k,
            width: p.width * k,
            height: PORT_LABEL_HEIGHT * k,
          },
        ]
      : []),
  ]);
}

export interface StepText {
  /** The line naming the kind shows above the title. */
  kindLine: boolean;
  subtitle: boolean;
  title: number;
  sub: number;
}

/** What a step shows at a zoom, and its font sizes, so that what shows is readable and fits. */
export function stepText(ports: readonly Port[], zoom: number): StepText {
  const title = TITLE_FONT * scaleFor(TITLE_FONT, TITLE_FONT_MIN, zoom);
  const sub = SUB_FONT * scaleFor(SUB_FONT, SUB_FONT_MIN, zoom);
  if (zoom >= FULL_ZOOM) return { kindLine: true, subtitle: true, title, sub };
  const labels = ports.length > 0 && portLabelsFit(ports, zoom);
  const room = labels
    ? PORT_LABEL_BOTTOM - PORT_LABEL_HEIGHT * portLabelScale(zoom)
    : NODE_HEIGHT - 2;
  return { kindLine: false, subtitle: 6 + (title + sub) * 1.3 <= room, title, sub };
}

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
    for (const text of new Set([shorten(r.text, 26), shorten(r.text, 12)])) {
      const width = (text.length * 6.4 + 10) * k;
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
