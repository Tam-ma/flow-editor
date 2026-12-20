import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { END } from "@flow-editor/core";
import { type DesktopDoc, desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { describe, expect, it } from "vitest";
import { laneCorners, overlap } from "../src/geometry.ts";
import { layoutFlow, layoutGraph } from "../src/layout.ts";

const graphOf = (name: string) => {
  const text = readFileSync(
    fileURLToPath(new URL(`../../source-desktop/fixtures/flows/${name}`, import.meta.url)),
    "utf8",
  );
  return desktopAdapter.toGraph(JSON.parse(text) as DesktopDoc, desktopCatalog);
};

describe("automatic layout", () => {
  it("places a linear flow top to bottom, ending at the end node", () => {
    const pos = layoutGraph(graphOf("sample.repos.list/1.0.0.json"));
    const y = (id: string) => pos.get(id)?.y ?? Number.NaN;
    expect(y("scan")).toBeLessThan(y("note"));
    expect(y("note")).toBeLessThan(y("share"));
    expect(y("share")).toBeLessThan(y(END));
  });

  it("places every step of a branching flow without overlaps", () => {
    const g = graphOf("sample.review/1.2.0.json");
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
    const g = graphOf("sample.repos.list/1.0.0.json");
    const pos = layoutGraph({ ...g, edges: g.edges.filter((e) => e.to !== END) });
    expect(pos.has(END)).toBe(false);
  });
});

describe("a route that passes other steps", () => {
  it("goes down a lane beside them, and crosses none", () => {
    const n = 12;
    const node = (i: number) => ({
      id: `s${i}`,
      kind: "action" as const,
      pointer: `/stages/${i}`,
    });
    const base = graphOf("sample.repos.list/1.0.0.json");
    const g = {
      ...base,
      nodes: Array.from({ length: n }, (_, i) => node(i)),
      edges: [
        ...Array.from({ length: n - 1 }, (_, i) => ({
          from: `s${i}`,
          to: `s${i + 1}`,
          kind: "next" as const,
        })),
        { from: "s1", to: `s${n - 1}`, kind: "case" as const, label: "a > 1" },
        { from: "s4", to: `s${n - 1}`, kind: "case" as const, label: "a > 2" },
        { from: "s8", to: "s2", kind: "on" as const, label: "again" },
      ],
    };
    const { boxes, lanes } = layoutFlow(g);
    expect([...lanes.keys()]).toEqual([n - 1, n, n + 1]);
    for (const [i, lane] of lanes) {
      const e = g.edges[i]!;
      const [from, to] = [boxes.get(e.from)!, boxes.get(e.to)!];
      const all = [...boxes.values()];
      const corners = laneCorners(
        { x: from.x + 60, y: from.y + from.height + 8 },
        { x: to.x + to.width / 2, y: to.y },
        lane,
        all,
      );
      corners.slice(1).forEach((b, j) => {
        const a = corners[j]!;
        const line = {
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          width: Math.abs(a.x - b.x) || 0.1,
          height: Math.abs(a.y - b.y) || 0.1,
        };
        // Every stretch is level or upright, and behind no step.
        expect(Math.min(line.width, line.height)).toBeLessThan(1);
        for (const [id, box] of boxes) {
          expect(overlap(line, box), `${e.from} to ${e.to} behind ${id}`).toBe(false);
        }
      });
    }
  });
});
