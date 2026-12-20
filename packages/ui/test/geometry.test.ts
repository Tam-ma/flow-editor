import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type DesktopDoc, desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { describe, expect, it } from "vitest";
import {
  fitReadable,
  fitWhole,
  isInside,
  keepInside,
  overlap,
  PORT_FONT,
  placeLabels,
  placesAround,
  portArea,
  portLabelScale,
  portLabelWidth,
  portRects,
  portsOf,
  type Rect,
  stepView,
} from "../src/geometry.ts";
import { layoutGraph, NODE_HEIGHT, NODE_WIDTH } from "../src/layout.ts";
import { cutTo, textWidth } from "../src/measure.ts";

const slots = (...labels: string[]) =>
  labels.map((label) => ({ handle: `on:${label}`, kind: "on" as const, label }));

describe("fitting the whole flow", () => {
  const sample = desktopAdapter.toGraph(
    JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL("../../source-desktop/fixtures/flows/sample.review/1.2.0.json", import.meta.url),
        ),
        "utf8",
      ),
    ) as DesktopDoc,
    desktopCatalog,
  );

  it.each([
    [330, 420],
    [398, 489],
    [1200, 300],
    [2000, 2000],
  ])("shows every step in a %i×%i pane, as large as it fits, never enlarged", (w, h) => {
    const boxes = [...layoutGraph(sample).values()];
    const v = fitWhole(boxes, w, h, 24);
    expect(v.zoom).toBeLessThanOrEqual(1);
    for (const b of boxes) {
      expect(b.x * v.zoom + v.x).toBeGreaterThanOrEqual(23.9);
      expect(b.y * v.zoom + v.y).toBeGreaterThanOrEqual(23.9);
      expect((b.x + b.width) * v.zoom + v.x).toBeLessThanOrEqual(w - 23.9);
      expect((b.y + b.height) * v.zoom + v.y).toBeLessThanOrEqual(h - 23.9);
    }
    const right = Math.max(...boxes.map((b) => (b.x + b.width) * v.zoom + v.x));
    const bottom = Math.max(...boxes.map((b) => (b.y + b.height) * v.zoom + v.y));
    expect(v.zoom === 1 || right > w - 26 || bottom > h - 26).toBe(true);
  });
});

describe("ports", () => {
  it("stand apart across the step, in order", () => {
    const ports = portsOf(slots("next", "found", "failed"));
    expect(ports.map((p) => p.text)).toEqual(["next", "found", "failed"]);
    for (const [i, p] of ports.entries()) {
      expect(p.x).toBeGreaterThan(i ? ports[i - 1]!.x : 0);
      expect(p.x).toBeLessThan(NODE_WIDTH);
    }
  });

  it("stay on the step however many there are", () => {
    const ports = portsOf(slots(...Array.from({ length: 14 }, (_, i) => `outcome number ${i}`)));
    expect(ports[0]!.x).toBeGreaterThan(0);
    expect(ports.at(-1)!.x).toBeLessThan(NODE_WIDTH);
    expect(stepView(ports, 1).labels).toBe(false);
  });

  it("show their labels while the labels, kept readable, do not meet", () => {
    const five = portsOf(slots("next", "changed", "unchanged", "limited", "failed"));
    const two = portsOf(slots("approved", "rejected"));
    expect(stepView(five, 1).labels).toBe(true);
    expect(stepView(five, 0.5).labels).toBe(false);
    expect(stepView(two, 0.7).labels).toBe(true);
    for (const z of [1, 0.8, 0.65, 0.5, 0.3])
      expect(PORT_FONT * portLabelScale(z) * z).toBeGreaterThanOrEqual(9.99);
  });

  it("shorten a long condition and keep the whole of it", () => {
    const [p] = portsOf([{ handle: "case:0", kind: "case", label: "steps.scan.output.count > 0" }]);
    expect(p?.text).toMatch(/…$/);
    expect(p?.label).toBe("steps.scan.output.count > 0");
  });
});

describe("what a port takes", () => {
  const crowded = portsOf(slots(...Array.from({ length: 16 }, (_, i) => `case ${i}`)));

  it("never reaches the next port, at any zoom", () => {
    for (const ports of [crowded, portsOf(slots("next", "found", "failed"))]) {
      for (let z = 0.05; z <= 1.6; z += 0.05) {
        for (const [i, p] of ports.entries()) {
          const next = ports[i + 1];
          if (!next) break;
          const reach = portArea(p, z).hit / 2 + portArea(next, z).hit / 2;
          expect(reach).toBeLessThanOrEqual(next.x - p.x + 1e-9);
        }
      }
    }
  });

  it("is for dragging only while it is large enough on screen", () => {
    expect(portArea(crowded[0]!, 1).usable).toBe(true);
    expect(portArea(crowded[0]!, 0.3).usable).toBe(false);
    const [alone] = portsOf(slots("next"));
    expect(portArea(alone!, 0.1).usable).toBe(true);
    expect(portArea(alone!, 0.1).hit * 0.1).toBeCloseTo(18);
  });
});

describe("what a step shows", () => {
  const three = portsOf(slots("next", "found", "failed"));

  it("is less as it gets smaller, and never a label on its words", () => {
    const seen = [1, 0.7, 0.42, 0.2].map((z) => stepView(three, z).detail);
    expect(seen).toEqual(["full", "compact", "name", "shape"]);
    for (const ports of [three, portsOf(slots("a")), [], portsOf(slots("next", "failed"))]) {
      for (let z = 0.05; z <= 1.6; z += 0.01) {
        const v = stepView(ports, z);
        if (v.detail === "shape") continue;
        expect(v.title * z).toBeGreaterThanOrEqual(11.49);
        expect(v.title * 1.3).toBeLessThanOrEqual(NODE_HEIGHT - 2);
        if (!v.labels) continue;
        const words =
          6 + (v.detail === "full" ? 16 : 0) + (v.title + (v.subtitle ? v.sub : 0)) * 1.3;
        const labels = portRects({ x: 0, y: 0, width: NODE_WIDTH, height: NODE_HEIGHT }, ports, z);
        const top = Math.min(...labels.map((r) => r.y));
        expect(top, `zoom ${z.toFixed(2)}`).toBeGreaterThanOrEqual(words - 1e-9);
      }
    }
  });

  it("gives a label the width of its letters, not of their number", () => {
    const [m, i] = portsOf(slots("MMMMMMMMMMMM", "iiiiiiiiiiii"));
    expect(m!.text).toMatch(/…$/);
    expect(i!.text).toBe("iiiiiiiiiiii");
    for (const p of [m!, i!])
      expect(portLabelWidth(p, 1)).toBeGreaterThanOrEqual(textWidth(p.text, PORT_FONT) + 4);
    expect(cutTo("MMMM", 1000, 10)).toBe("MMMM");
    expect(textWidth(cutTo("M".repeat(50), 80, 10), 10)).toBeLessThanOrEqual(80);
  });
});

describe("keeping a step in the pane", () => {
  const box = { x: 500, y: 100, width: 220, height: 66 };
  it("leaves a view that shows it, and otherwise moves it as little as it takes", () => {
    const v = { x: 0, y: 0, zoom: 1 };
    expect(keepInside(v, box, 800, 600, 20)).toEqual(v);
    expect(keepInside(v, box, 600, 600, 20)).toEqual({ x: -140, y: 0, zoom: 1 });
    expect(keepInside({ x: -600, y: 0, zoom: 1 }, box, 600, 600, 20).x).toBe(-480);
    expect(isInside(v, box, 800, 600)).toBe(true);
    expect(isInside(v, box, 600, 600)).toBe(false);
    // With room for the ring of the focus around it: a step just in the pane is not enough.
    expect(isInside(v, box, 720, 600)).toBe(true);
    expect(isInside(v, box, 720, 600, 5)).toBe(false);
    expect(isInside(v, box, 725, 600, 5)).toBe(true);
    expect(isInside({ ...v, y: -96 }, box, 800, 600, 5)).toBe(false);
    // Larger than the pane: its middle is in the middle.
    expect(keepInside(v, box, 100, 600, 20).x).toBe(50 - 610);
  });
});

describe("route labels", () => {
  const route = (id: string, x: number, y: number, text = "on timeout") => ({
    id,
    text,
    at: [{ x, y }],
  });
  const rects = (m: ReturnType<typeof placeLabels>): Rect[] =>
    [...m.values()].map((l) => ({
      x: l.x - l.width / 2,
      y: l.y - l.height / 2,
      width: l.width,
      height: l.height,
    }));

  it("never cover a step or another label", () => {
    const step = { x: 0, y: 0, width: 220, height: 66 };
    const routes = [
      route("on-step", 100, 30),
      route("a", 100, 120),
      route("b", 110, 122),
      route("c", 400, 120),
    ];
    for (const zoom of [1, 0.6, 0.4]) {
      const placed = placeLabels(routes, [step], zoom);
      expect([...placed.keys()]).toEqual(["a", "c"]);
      const all = [step, ...rects(placed)];
      for (let i = 0; i < all.length; i++) {
        for (let j = i + 1; j < all.length; j++) expect(overlap(all[i]!, all[j]!)).toBe(false);
      }
    }
  });

  it("take another place along the route, or a shorter text, before going", () => {
    const step = { x: 0, y: 0, width: 220, height: 66 };
    const moved = placeLabels(
      [
        {
          id: "r",
          text: "failed",
          at: [
            { x: 100, y: 30 },
            { x: 100, y: 120 },
          ],
        },
      ],
      [step],
      1,
    );
    expect(moved.get("r")).toMatchObject({ x: 100, y: 120, text: "failed" });
    const between = [
      { x: 0, y: 100, width: 100, height: 40 },
      { x: 210, y: 100, width: 100, height: 40 },
    ];
    const short = placeLabels(
      [route("r", 155, 120, "steps.scan.output.count > 0")],
      between,
      1,
    ).get("r");
    expect(short?.text).toMatch(/…$/);
    expect(short?.width).toBeLessThan(110);
  });
});

describe("a fitted flow can be read", () => {
  const step = (x: number, y: number) => ({ x, y, width: 220, height: 66 });
  const column = (n: number, x = 0) => Array.from({ length: n }, (_, i) => step(x, i * 112));
  const named = (zoom: number) => expect(stepView([], zoom).detail).not.toBe("shape");

  it("as the whole flow, where its names fit", () => {
    const boxes = column(6);
    const at = fitReadable(boxes, boxes[0]!, 480, 600, 22);
    expect(at).toEqual({ view: fitWhole(boxes, 480, 600, 22), whole: true });
  });

  it("gives up some of the room around it before it is cut off", () => {
    const boxes = column(9);
    expect(stepView([], fitWhole(boxes, 480, 290, 22).zoom).detail).toBe("shape");
    const { view, whole } = fitReadable(boxes, boxes[0]!, 480, 290, 22);
    expect(whole).toBe(true);
    named(view.zoom);
    for (const b of boxes) expect(isInside(view, b, 480, 290)).toBe(true);
    // The outcomes that find no room beside the end stand in a row below it.
    const end = boxes.at(-1)!;
    const row = placesAround(end, 0, 220, view.zoom).at(-1)!;
    const half = (16 * 10.5) / 11 / 2;
    expect(row.y * view.zoom + view.y + half).toBeLessThanOrEqual(290);
  });

  it("never goes below the zoom of the names: it then shows where the flow starts", () => {
    const boxes = column(28);
    const { view, whole } = fitReadable(boxes, boxes[0]!, 480, 420, 22);
    expect(whole).toBe(false);
    named(view.zoom);
    expect(boxes[0]!.y * view.zoom + view.y).toBeCloseTo(22);
    // A flow that is not too wide stays in the middle.
    expect(110 * view.zoom + view.x).toBeCloseTo(240);
  });

  it("shows the first step of a flow that is too wide, with no empty space beside it", () => {
    const row = Array.from({ length: 20 }, (_, i) => step(i * 260, 112));
    for (const x of [0, 2600, 19 * 260]) {
      const first = step(x, 0);
      const { view } = fitReadable([first, ...row], first, 480, 420, 22);
      expect(isInside(view, first, 480, 420)).toBe(true);
      expect(view.x).toBeLessThanOrEqual(22);
      expect((19 * 260 + 220) * view.zoom + view.x).toBeGreaterThanOrEqual(480 - 22 - 0.001);
    }
  });
});
