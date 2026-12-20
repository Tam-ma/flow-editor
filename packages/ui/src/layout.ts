import { Graph, layout } from "@dagrejs/dagre";
import { END, type FlowGraph } from "@flow-editor/core";

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const NODE_WIDTH = 232;
export const NODE_HEIGHT = 92;
export const END_WIDTH = 96;
export const END_HEIGHT = 40;

/**
 * Places the steps top to bottom (dagre's layered layout). Returns each step's top-left
 * corner and size, plus {@link END} when a route ends the flow. Routes to steps that do not
 * exist are left out.
 */
export function layoutGraph(g: FlowGraph): Map<string, Box> {
  const dg = new Graph({ multigraph: true });
  dg.setGraph({ rankdir: "TB", nodesep: 48, ranksep: 64, edgesep: 24, marginx: 24, marginy: 24 });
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
  const out = new Map<string, Box>();
  for (const id of dg.nodes()) {
    const n = dg.node(id) as { x: number; y: number; width: number; height: number };
    out.set(id, { x: n.x - n.width / 2, y: n.y - n.height / 2, width: n.width, height: n.height });
  }
  return out;
}
