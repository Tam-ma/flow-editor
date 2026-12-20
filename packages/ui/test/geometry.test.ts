import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type DesktopDoc, desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { describe, expect, it } from "vitest";
import {
  fitWhole,
  overlap,
  PORT_FONT,
  placeLabels,
  portLabelScale,
  portLabelsFit,
  portsOf,
  type Rect,
} from "../src/geometry.ts";
import { layoutGraph, NODE_WIDTH } from "../src/layout.ts";

const slots = (...labels: string[]) =>
  labels.map((label) => ({ handle: `on:${label}`, kind: "on" as const, label }));

describe("fitting the whole flow", () => {
  const sample = desktopAdapter.toGraph(
    JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL(
            "../../source-desktop/fixtures/flows/project.review.sample/1.2.0.json",
            import.meta.url,
          ),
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
    expect(portLabelsFit(ports, 1)).toBe(false);
  });

  it("show their labels while the labels, kept readable, do not meet", () => {
    const five = portsOf(slots("next", "changed", "unchanged", "limited", "failed"));
    const two = portsOf(slots("approved", "rejected"));
    expect(portLabelsFit(five, 1)).toBe(true);
    expect(portLabelsFit(five, 0.5)).toBe(false);
    expect(portLabelsFit(two, 0.7)).toBe(true);
    for (const z of [1, 0.8, 0.65, 0.5, 0.3])
      expect(PORT_FONT * portLabelScale(z) * z).toBeGreaterThanOrEqual(9.99);
  });

  it("shorten a long condition and keep the whole of it", () => {
    const [p] = portsOf([{ handle: "case:0", kind: "case", label: "steps.find.output.count > 0" }]);
    expect(p?.text).toMatch(/…$/);
    expect(p?.label).toBe("steps.find.output.count > 0");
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
      [route("r", 155, 120, "steps.find.output.count > 0")],
      between,
      1,
    ).get("r");
    expect(short?.text).toMatch(/…$/);
    expect(short?.width).toBeLessThan(110);
  });
});
