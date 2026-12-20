import { Graph, layout } from "@dagrejs/dagre";
import { END, type FlowGraph } from "@flow-editor/core";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const NODE_WIDTH = 220;
export const NODE_HEIGHT = 66;
export const END_WIDTH = 96;
export const END_HEIGHT = 40;

export interface Point {
  x: number;
  y: number;
}

export interface Layout {
  /** Each step's top-left corner and size, plus {@link END} when a route ends the flow. */
  boxes: Map<string, Box>;
  /** By its place in the graph's edges: the way a route past other steps takes beside them. */
  lanes: Map<number, Point[]>;
}

/**
 * Places the steps top to bottom (dagre's layered layout). Returns each step's top-left
 * corner and size, plus {@link END} when a route ends the flow, and the lanes of the routes that
 * pass other steps. Routes to steps that do not exist are left out.
 */
export function layoutFlow(g: FlowGraph): Layout {
  const dg = new Graph({ multigraph: true });
  dg.setGraph({ rankdir: "TB", nodesep: 40, ranksep: 46, edgesep: 20, marginx: 16, marginy: 16 });
  dg.setDefaultEdgeLabel(() => ({}));
  const ids = new Set(g.nodes.map((n) => n.id));
  for (const n of g.nodes) dg.setNode(n.id, { width: NODE_WIDTH, height: NODE_HEIGHT });
  const ends = g.edges.some((e) => e.to === END && ids.has(e.from));
  if (ends) dg.setNode(END, { width: END_WIDTH, height: END_HEIGHT });
  g.edges.forEach((e, i) => {
    if (!ids.has(e.from) || !(ids.has(e.to) || e.to === END)) return;
    // Labelled routes get room for their label.
    dg.setEdge(e.from, e.to, { width: e.label ? 60 : 0, height: e.label ? 18 : 0 }, `e${i}`);
  });
  layout(dg);
  const boxes = new Map<string, Box>();
  for (const id of dg.nodes()) {
    const n = dg.node(id) as { x: number; y: number; width: number; height: number };
    boxes.set(id, {
      x: n.x - n.width / 2,
      y: n.y - n.height / 2,
      width: n.width,
      height: n.height,
    });
  }
  const lanes = new Map<number, Point[]>();
  g.edges.forEach((e, i) => {
    const [from, to] = [boxes.get(e.from), boxes.get(e.to)];
    if (!from || !to || e.from === e.to) return;
    // The next row is one gap away; anything further has a row in between.
    const [upper, lower] = from.y < to.y ? [from, to] : [to, from];
    if (lower.y - (upper.y + upper.height) < NODE_HEIGHT) return;
    const { points } = dg.edge(e.from, e.to, `e${i}`) as { points: Point[] };
    const lane = points.slice(1, -1);
    if (lane.length) lanes.set(i, lane);
  });
  return { boxes, lanes };
}

/** The steps' places alone. */
export const layoutGraph = (g: FlowGraph): Map<string, Box> => layoutFlow(g).boxes;
