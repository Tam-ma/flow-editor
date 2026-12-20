/** How the graph of two versions is drawn: what each step and route has as a mark. */
import {
  type EdgeKind,
  edgeHandles,
  type FlowEdge,
  type GraphDiff,
  type RouteDiff,
  type StepState,
} from "@flow-editor/core";
import { type GraphMarks, type RouteMark, routeText, type StepMark } from "../components/marks.ts";

const COLORS = {
  added: "var(--route-go)",
  removed: "var(--route-stop)",
  changed: "var(--route-limit)",
  same: "var(--route-same)",
};

const STEPS: Record<StepState, StepMark | undefined> = {
  same: undefined,
  added: { state: "added", sign: "+", word: "added" },
  removed: { state: "removed", sign: "−", word: "removed" },
  changed: { state: "changed", sign: "~", word: "changed" },
};
const MOVED: StepMark = { state: "moved", sign: "↕", word: "moved" };

/** A sign, a colour and a line: no state is told by its colour alone. */
const ROUTES: Record<RouteDiff["state"], { sign: string } & Omit<RouteMark, "text">> = {
  same: { sign: "", color: COLORS.same, width: 1.4 },
  added: { sign: "+ ", color: COLORS.added, width: 2.8 },
  moved: { sign: "→ ", color: COLORS.added, width: 2.8 },
  changed: { sign: "~ ", color: COLORS.changed, width: 2.8 },
  was: { sign: "− ", color: COLORS.removed, width: 1.8, dash: "6 4" },
  removed: { sign: "− ", color: COLORS.removed, width: 1.8, dash: "6 4" },
};

/** The states of routes, for the key under the graph. */
export const ROUTE_KEY = [
  { ...ROUTES.added, text: "new route" },
  { ...ROUTES.moved, text: "goes elsewhere now" },
  { ...ROUTES.removed, text: "as it was, or removed" },
  { ...ROUTES.changed, text: "another condition" },
];

export interface Slot {
  handle: string;
  kind: EdgeKind;
  label: string;
}

export interface DiffMarks extends GraphMarks {
  /** Where each route of the graph leaves its step, by its place. */
  handles: string[];
  /** The places routes leave a step from, in both versions. */
  slots(step: string): Slot[];
}

export function marksOf(diff: GraphDiff): DiffMarks {
  const { routes, steps } = diff;
  const places = new Map(routes.map((r, i) => [r.edge, i]));
  const own = edgeHandles(routes.map((r) => r.edge));
  // Where a route went is drawn from the place it leaves from now.
  const now = new Map<FlowEdge, number>();
  for (const r of routes) if (r.was) now.set(r.was, places.get(r.edge) as number);
  const handles = routes.map((r, i) =>
    r.state === "was" ? (own[now.get(r.edge) ?? i] as string) : (own[i] as string),
  );
  const slots = new Map<string, Map<string, Slot>>();
  routes.forEach(({ edge }, i) => {
    const at = slots.get(edge.from) ?? new Map<string, Slot>();
    slots.set(edge.from, at);
    const handle = handles[i] as string;
    const label = routeText(edge) || edge.kind;
    if (!at.has(handle)) at.set(handle, { handle, kind: edge.kind, label });
  });
  const moved = new Set(diff.moved);
  const route = new Map(
    routes.map(({ edge, state }): [FlowEdge, RouteMark] => {
      const { sign, ...look } = ROUTES[state];
      const text = sign ? sign + (routeText(edge) || edge.kind) : routeText(edge);
      return [edge, { ...look, text, ...(sign ? {} : { quiet: true }) }];
    }),
  );
  return {
    handles,
    slots: (id) => [...(slots.get(id)?.values() ?? [])],
    step: (id) => STEPS[steps.get(id) ?? "same"] ?? (moved.has(id) ? MOVED : undefined),
    route: (edge) => route.get(edge),
  };
}
