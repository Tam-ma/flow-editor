import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { END, type FlowEdge, type FlowGraph } from "@flow-editor/core";
import { type DesktopDoc, desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { liteAdapter, liteCheckoutContract } from "@flow-editor/source-lite";
import { describe, expect, it } from "vitest";
import { loopRect, overlap, type Rect } from "../src/geometry.ts";
import { type Layout, layoutFlow, layoutGraph, NODE_WIDTH, type Point } from "../src/layout.ts";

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

/** The sample playbook of nine steps. */
const playbook = (): FlowGraph => {
  const url = new URL(
    "../../source-lite/fixtures/packs/sample-pack/pack-1.1.1.json",
    import.meta.url,
  );
  const { catalog } = liteCheckoutContract([]);
  const adapter = liteAdapter(0, catalog);
  return adapter.toGraph(adapter.parse(readFileSync(fileURLToPath(url), "utf8")).doc!, catalog);
};

/** A flow from its routes, each as "from outcome to". */
const flowOf = (...routes: string[]): FlowGraph => {
  const edges = routes.map((r): FlowEdge => {
    const [from, label, to] = r.split(" ") as [string, string, string];
    return { from, to: to === "end" ? END : to, kind: "on", label };
  });
  const ids = [...new Set(edges.flatMap((e) => [e.from, e.to]))].filter((id) => id !== END);
  const sample = graphOf("sample.repos.list/1.0.0.json");
  const nodes = ids.map((id) => ({ ...sample.nodes[0]!, id }));
  return { ...sample, entry: ids[0] ?? null, nodes, edges };
};

const lines = (corners: readonly Point[]) =>
  corners.slice(1).map((b, i): Rect => {
    const a = corners[i]!;
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      width: Math.abs(a.x - b.x),
      height: Math.abs(a.y - b.y),
    };
  });

/** What is wrong with a layout: steps on each other, lines that slant or run over a step. */
function faults(g: FlowGraph, l: Layout): string[] {
  const wrong: string[] = [];
  const boxes = [...l.boxes];
  for (const [i, [a, p]] of boxes.entries())
    for (const [b, q] of boxes.slice(i + 1)) if (overlap(p, q)) wrong.push(`${a} is on ${b}`);
  const marks = [...l.loops.keys()].map((id) => loopRect(l.boxes.get(id)!, 0.1));
  const drawn = [
    ...[...l.routes].map(([i, c]) => [`${g.edges[i]!.from}->${g.edges[i]!.to}`, c] as const),
    ...l.endLane.map((c) => ["the lane", c] as const),
  ];
  for (const [name, corners] of drawn) {
    for (const r of lines(corners)) {
      if (r.width > 0.01 && r.height > 0.01) wrong.push(`${name} slants`);
      // A line has no width: give it one to see what it is on.
      const line = { x: r.x - 1, y: r.y - 1, width: r.width + 2, height: r.height + 2 };
      for (const [id, b] of boxes) {
        const inner = { x: b.x, y: b.y + 2, width: b.width, height: b.height - 4 };
        if (overlap(line, inner)) wrong.push(`${name} runs over ${id}`);
      }
      if (marks.some((m) => overlap(line, m))) wrong.push(`${name} runs over a mark`);
    }
  }
  for (const [i, e] of g.edges.entries()) {
    const ways = [l.routes.has(i), l.loops.get(e.from)?.includes(i) ?? false];
    if (ways[0] === ways[1])
      wrong.push(`${e.from}->${e.to} is drawn ${ways[0] ? "twice" : "never"}`);
  }
  return wrong;
}

describe("the main path", () => {
  it("goes straight down, with the steps off it beside it", () => {
    const g = playbook();
    const l = layoutFlow(g);
    const at = (id: string) => l.boxes.get(id)!;
    const main = ["measure", "mark", "fold", "fly", "judge", "show"];
    for (const [i, id] of main.entries()) {
      expect(at(id).x, id).toBe(at("measure").x);
      if (i) expect(at(id).y, id).toBeGreaterThan(at(main[i - 1]!).y + at(id).height);
    }
    for (const id of ["smooth", "shelve", "stack"])
      expect(at(id).x, id).toBeGreaterThanOrEqual(at("measure").x + NODE_WIDTH);
    const end = at(END);
    expect(end.x + end.width / 2).toBe(at("measure").x + NODE_WIDTH / 2);
    expect(faults(g, l)).toEqual([]);
  });

  it("is the good path even when a failure is listed first", () => {
    const g = flowOf("a failed b", "a pass c", "c pass end", "b next end");
    const l = layoutFlow(g);
    expect(l.boxes.get("c")!.x).toBe(l.boxes.get("a")!.x);
    expect(l.boxes.get("b")!.x).not.toBe(l.boxes.get("a")!.x);
  });

  it("puts a step that only a return leads up to below the one it follows", () => {
    const l = layoutFlow(flowOf("a pass b", "b pass c", "b fail fix", "fix pass a", "c pass end"));
    const y = (id: string) => l.boxes.get(id)!.y;
    expect([y("a") < y("b"), y("b") < y("c"), y("b") < y("fix")]).toEqual([true, true, true]);
  });

  it("takes less room than the 1465 by 1080 that nine steps took", () => {
    const boxes = [...layoutGraph(playbook()).values()];
    const right = Math.max(...boxes.map((b) => b.x + b.width));
    const left = Math.min(...boxes.map((b) => b.x));
    expect(right - left).toBeLessThan(600);
    expect(Math.max(...boxes.map((b) => b.y + b.height))).toBeLessThan(1080);
  });
});

describe("routes", () => {
  it("back to their own step are a mark on it, not a line", () => {
    const g = flowOf("a fail a", "a retry a", "a pass end");
    const l = layoutFlow(g);
    expect(l.loops).toEqual(new Map([["a", [0, 1]]]));
    expect([...l.routes.keys()]).toEqual([2]);
  });

  it("to the end become one lane, which the good path goes past", () => {
    const g = playbook();
    const l = layoutFlow(g);
    const toEnd = g.edges.flatMap((e, i) => (e.to === END ? [i] : []));
    expect(toEnd.length).toBeGreaterThan(5);
    const alone = toEnd.filter((i) => !l.merged.has(i));
    expect(alone.map((i) => `${g.edges[i]!.from} ${g.edges[i]!.label}`)).toEqual(["show pass"]);
    // One line into the end, whatever joins it.
    const end = l.boxes.get(END)!;
    const into = l.endLane.filter((c) => c.at(-1)!.y === end.y);
    expect(into).toHaveLength(1);
    // Each one that joins stops on the lane.
    for (const i of l.merged) {
      const at = l.routes.get(i)!.at(-1)!;
      const on = l.endLane
        .flatMap(lines)
        .some((r) =>
          overlap(
            { ...r, width: r.width + 1, height: r.height + 1 },
            { ...at, width: 1, height: 1 },
          ),
        );
      expect(on, `${g.edges[i]!.from} ${g.edges[i]!.label}`).toBe(true);
    }
  });

  it("need no lane when only the good path ends", () => {
    expect(layoutFlow(flowOf("a pass b", "b pass end")).endLane).toEqual([]);
  });

  it("never slant, and never run over a step or a mark, however the flow is tangled", () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    const outcomes = ["pass", "failed", "retry", "exhausted", "found", "next"];
    for (let round = 0; round < 300; round++) {
      const size = 1 + random(12);
      const routes = Array.from({ length: size }, (_, i) =>
        Array.from({ length: 1 + random(4) }, () => {
          const to = random(size + 2);
          return `s${i} ${outcomes[random(outcomes.length)]} ${to < size ? `s${to}` : "end"}`;
        }),
      ).flat();
      const g = flowOf(...routes);
      const spread = (i: number) => 20 + ((i * 37) % (NODE_WIDTH - 40));
      expect(faults(g, layoutFlow(g, { portX: spread })), routes.join("\n")).toEqual([]);
    }
  });

  it("of an empty flow are none", () => {
    const l = layoutFlow({ ...flowOf(), entry: null });
    expect([l.boxes.size, l.routes.size, l.endLane.length]).toEqual([0, 0, 0]);
  });
});
