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

/**
 * Places the steps top to bottom (dagre's layered layout). Returns each step's top-left
 * corner and size, plus {@link END} when a route ends the flow. Routes to steps that do not
 * exist are left out.
 */
export function layoutGraph(g: FlowGraph): Map<string, Box> {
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
  const out = new Map<string, Box>();
  for (const id of dg.nodes()) {
    const n = dg.node(id) as { x: number; y: number; width: number; height: number };
    out.set(id, { x: n.x - n.width / 2, y: n.y - n.height / 2, width: n.width, height: n.height });
  }
  return out;
}

/**
 * The horizontal pan for a flow wider than the view: the one, among those that line a step's
 * edge up with the view's, that shows the most whole steps while `focus` is whole; the nearest
 * to centring `focus` wins a tie.
 */
export function panAcross(boxes: Box[], focus: Box, zoom: number, width: number, pad: number) {
  const whole = (b: Box, x: number) => b.x * zoom + x >= 0 && (b.x + b.width) * zoom + x <= width;
  const centred = width / 2 - (focus.x + focus.width / 2) * zoom;
  const candidates = [
    centred,
    ...boxes.flatMap((b) => [pad - b.x * zoom, width - pad - (b.x + b.width) * zoom]),
  ].filter((x) => whole(focus, x));
  let best = centred;
  let bestCount = -1;
  for (const x of candidates) {
    const count = boxes.filter((b) => whole(b, x)).length;
    if (
      count > bestCount ||
      (count === bestCount && Math.abs(x - centred) < Math.abs(best - centred))
    ) {
      best = x;
      bestCount = count;
    }
  }
  return best;
}
