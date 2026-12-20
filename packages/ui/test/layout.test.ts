import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { END } from "@flow-editor/core";
import { type DesktopDoc, desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { describe, expect, it } from "vitest";
import { layoutGraph, panAcross } from "../src/layout.ts";

const graphOf = (name: string) => {
  const text = readFileSync(
    fileURLToPath(new URL(`../../source-desktop/fixtures/flows/${name}`, import.meta.url)),
    "utf8",
  );
  return desktopAdapter.toGraph(JSON.parse(text) as DesktopDoc, desktopCatalog);
};

describe("automatic layout", () => {
  it("places a linear flow top to bottom, ending at the end node", () => {
    const pos = layoutGraph(graphOf("project.repos.discover/1.0.0.json"));
    const y = (id: string) => pos.get(id)?.y ?? Number.NaN;
    expect(y("find")).toBeLessThan(y("record"));
    expect(y("record")).toBeLessThan(y("report"));
    expect(y("report")).toBeLessThan(y(END));
  });

  it("places every step of a branching flow without overlaps", () => {
    const g = graphOf("project.review.sample/1.2.0.json");
    const pos = layoutGraph(g);
    for (const n of g.nodes) expect(pos.has(n.id), n.id).toBe(true);
    const boxes = [...pos.values()];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const apart =
          a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y;
        expect(apart).toBe(true);
      }
    }
  });

  it("leaves out the end node when nothing ends the flow", () => {
    const g = graphOf("project.repos.discover/1.0.0.json");
    const pos = layoutGraph({ ...g, edges: g.edges.filter((e) => e.to !== END) });
    expect(pos.has(END)).toBe(false);
  });
});

describe("panning a flow wider than the view", () => {
  const box = (x: number) => ({ x, y: 0, width: 200, height: 60 });
  it("shows as many whole steps as fit, with the focused one among them", () => {
    // Three columns 0, 250, 500; a view 480 wide at zoom 1 fits two of them.
    const boxes = [box(0), box(0), box(250), box(500)];
    const x = panAcross(boxes, box(250), 1, 480, 20);
    const whole = boxes.filter((b) => b.x + x >= 0 && b.x + b.width + x <= 480);
    expect(whole).toHaveLength(3);
    expect(250 + x).toBeGreaterThanOrEqual(0);
  });

  it("keeps the focused step whole even when another pan shows more", () => {
    const boxes = [box(0), box(0), box(0), box(500)];
    const x = panAcross(boxes, box(500), 1, 480, 20);
    expect(500 + x).toBeGreaterThanOrEqual(0);
    expect(700 + x).toBeLessThanOrEqual(480);
  });
});
