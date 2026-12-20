/** The graphs of two versions as one, with what came, went and moved. */
import { edgeHandles } from "../editor.ts";
import { END, type FlowEdge, type FlowGraph, type FlowNode } from "../model.ts";

export type StepState = "same" | "added" | "removed" | "changed";

export interface RouteDiff {
  edge: FlowEdge;
  /**
   * `moved`: it now goes elsewhere, and `was` is how it went; a route `was` draws that. `changed`: a
   * condition that reads otherwise, on the way it was.
   */
  state: "same" | "added" | "removed" | "moved" | "changed" | "was";
  was?: FlowEdge;
}

export interface GraphDiff {
  /** Every step of both versions. */
  steps: Map<string, StepState>;
  /** The steps of both that have another place in the list. */
  moved: string[];
  routes: RouteDiff[];
  /** The newer version's graph with the steps and routes that went, to draw both at once. */
  graph: FlowGraph;
}

/** What of `b` is not in the longest run that has the same order in `a`. Both have each item once. */
function outOfOrder(a: readonly string[], b: readonly string[]): string[] {
  const place = new Map(a.map((x, i) => [x, i]));
  const at = b.map((x) => place.get(x) ?? -1);
  // The end of the best run of each length, and what came before each item in its run.
  const ends: number[] = [];
  const before = at.map(() => -1);
  at.forEach((p, i) => {
    let [lo, hi] = [0, ends.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((at[ends[mid] as number] as number) < p) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) before[i] = ends[lo - 1] as number;
    ends[lo] = i;
  });
  const kept = new Set<string>();
  for (let i = ends.at(-1) ?? -1; i >= 0; i = before[i] as number) kept.add(b[i] as string);
  return b.filter((x) => !kept.has(x));
}

const sameWay = (a: FlowEdge, b: FlowEdge) => a.to === b.to && a.target === b.target;
const sameSlot = (a: FlowEdge, b: FlowEdge) => a.kind === b.kind && a.label === b.label;

/** Pairs the routes of one step: the same ones first, then by what they are for. */
function pairRoutes(before: readonly FlowEdge[], after: readonly FlowEdge[]): RouteDiff[] {
  const left = new Set(before);
  const paired = new Map<FlowEdge, RouteDiff>();
  const take = (
    state: RouteDiff["state"],
    match: (was: FlowEdge, now: FlowEdge) => boolean,
  ): void => {
    for (const edge of after) {
      if (paired.has(edge)) continue;
      const was = [...left].find((e) => match(e, edge));
      if (!was) continue;
      left.delete(was);
      paired.set(edge, state === "same" ? { edge, state } : { edge, state, was });
    }
  };
  take("same", (a, b) => sameSlot(a, b) && sameWay(a, b));
  // Branches that run side by side have no name: each is where it goes.
  take("moved", (a, b) => a.kind !== "fork" && sameSlot(a, b));
  take("changed", (a, b) => a.kind === "case" && b.kind === "case" && sameWay(a, b));
  return [
    ...after.map((edge): RouteDiff => paired.get(edge) ?? { edge, state: "added" }),
    ...[...paired.values()].flatMap(({ state, edge, was }): RouteDiff[] =>
      state === "moved" && was && was.to !== edge.to ? [{ edge: was, state: "was" }] : [],
    ),
    ...[...left].map((edge): RouteDiff => ({ edge, state: "removed" })),
  ];
}

const byStep = (g: FlowGraph) => {
  const out = new Map<string, FlowEdge[]>();
  for (const e of g.edges) {
    const l = out.get(e.from);
    if (l) l.push(e);
    else out.set(e.from, [e]);
  }
  return out;
};

/** The steps of both versions: the newer one's order, with those that went where they were. */
function bothSteps(before: readonly FlowNode[], after: readonly FlowNode[]): FlowNode[] {
  const now = new Set(after.map((n) => n.id));
  const out = [...after];
  before.forEach((n, i) => {
    if (now.has(n.id)) return;
    const previous = before[i - 1];
    const at = previous ? out.findIndex((x) => x.id === previous.id) : -1;
    out.splice(at + 1, 0, n);
  });
  return out;
}

export function diffGraphs(before: FlowGraph, after: FlowGraph): GraphDiff {
  const was = new Set(before.nodes.map((n) => n.id));
  const now = new Set(after.nodes.map((n) => n.id));
  const steps = new Map<string, StepState>();
  const nodes = bothSteps(before.nodes, after.nodes);
  for (const { id } of nodes) {
    steps.set(id, !was.has(id) ? "added" : !now.has(id) ? "removed" : "same");
  }
  const common = (g: FlowGraph) => [
    ...new Set(g.nodes.map((n) => n.id).filter((id) => was.has(id) && now.has(id))),
  ];
  const [old, next] = [byStep(before), byStep(after)];
  const routes = [...new Set([...next.keys(), ...old.keys()])].flatMap((id) =>
    pairRoutes(old.get(id) ?? [], next.get(id) ?? []),
  );
  // The ones there are now, as they are numbered in the newer version, then those that went.
  const order = new Map(after.edges.map((e, i) => [e, i]));
  routes.sort((a, b) => (order.get(a.edge) ?? Infinity) - (order.get(b.edge) ?? Infinity) || 0);
  return {
    steps,
    moved: outOfOrder(common(before), common(after)),
    routes,
    graph: { ...after, nodes, edges: routes.map((r) => r.edge) },
  };
}

const SLOT: Partial<Record<FlowEdge["kind"], string>> = {
  else: ", else",
  fork: ", side by side",
  body: ", its body",
  approved: ", when approved",
  rejected: ", when rejected",
  timeout: ", on timeout",
};

const slotWords = (e: FlowEdge) =>
  e.kind === "on"
    ? `, on ${e.label ?? ""}`
    : e.kind === "case"
      ? `, when ${e.label ?? ""}`
      : (SLOT[e.kind] ?? "");

/** What an engine does instead of going to a step, now and then. */
const WAYS: Record<string, readonly [now: string, then: string]> = {
  complete: ["completes the run", "completed it"],
  escalate: ["escalates", "escalated"],
  halt: ["halts the run", "halted it"],
  retry: ["tries again", "tried again"],
};

const place = (e: FlowEdge) => (e.to === END ? "the end" : e.to);
const wayOf = (e: FlowEdge) => WAYS[e.target ?? ""];

/** A route's change as a sentence; null when there is none to tell. */
export function routeWords({ edge, state, was }: RouteDiff): string | null {
  const who = `Step ${edge.from}${slotWords(edge)}`;
  const way = wayOf(edge);
  switch (state) {
    case "added":
      return way ? `${who}: a new route, ${way[0]}` : `${who}: a new route, to ${place(edge)}`;
    case "removed":
      return way
        ? `${who}: the route was removed (it ${way[1]})`
        : `${who}: the route to ${place(edge)} was removed`;
    case "moved": {
      if (!was) return null;
      const then = wayOf(was)?.[1] ?? `went to ${place(was)}`;
      if (edge.kind === "next" && !way) {
        return `${who} goes on to ${place(edge)} (it ${then})`;
      }
      return `${who}: ${way?.[0] ?? `goes to ${place(edge)}`} (it ${then})`;
    }
    case "changed":
      return `${who}: the condition changed (it was ${was?.label ?? ""})`;
    default:
      return null;
  }
}

/** The steps whose conditions are tried in another order, of those they have in both versions. */
export function reorderedConditions(before: FlowGraph, after: FlowGraph): string[] {
  const conditions = (g: FlowGraph, id: string) =>
    g.edges.filter((e) => e.from === id && e.kind === "case").map((e) => e.label ?? "");
  return after.nodes
    .map((n) => n.id)
    .filter((id) => {
      const [a, b] = [conditions(before, id), conditions(after, id)];
      const both = a.filter((x) => b.includes(x));
      return both.some((x, i) => x !== b.filter((y) => a.includes(y))[i]);
    });
}

/** A key for a route: the step and the slot it leaves from. */
export const routeKeys = (edges: readonly FlowEdge[]): Map<FlowEdge, string> => {
  const handles = edgeHandles(edges);
  return new Map(edges.map((e, i) => [e, `route:${e.from}/${handles[i]}/${e.to}`]));
};
