import { outcomeWords } from "./field-words.ts";
import { joinPointer } from "./locate.ts";
import {
  type ActionCatalog,
  type CatalogAction,
  END,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  type Issue,
  type ValidationContext,
} from "./model.ts";
import { parseVersion, satisfies, validRange } from "./semver.ts";

export function actionOf(
  catalog: ActionCatalog,
  id: string | undefined,
): CatalogAction | undefined {
  return id === undefined ? undefined : catalog.actions.find((a) => a.id === id);
}

/** The triggers a flow can name; null when the catalog does not say, and any name may do. */
export function triggersOf(catalog: ActionCatalog): { id: string; title?: string }[] | null {
  if (catalog.triggers) return catalog.triggers;
  const named = Object.keys(catalog.engine?.features ?? {}).filter((f) => f.startsWith(TRIGGER));
  return named.length ? named.map((f) => ({ id: f.slice(TRIGGER.length) })) : null;
}
const TRIGGER = "trigger:";

/** Why no step can run an action that is not among the catalog's `actions`. */
export function whyNotCallable(catalog: ActionCatalog, id: string): string {
  const other = catalog.notCallable?.find((a) => a.id === id);
  if (!other) return "is not in the list of actions";
  return `a flow cannot call: ${other.not_callable_reason || "no flow step does this yet"}`;
}

export function outgoing(g: FlowGraph, edges: FlowEdge[] = g.edges): Map<string, FlowEdge[]> {
  const out = new Map<string, FlowEdge[]>();
  for (const e of edges) {
    const list = out.get(e.from) ?? [];
    list.push(e);
    out.set(e.from, list);
  }
  return out;
}

/** The outcomes a step's fallback route (`next`) carries: those no outcome route handles. */
function fallbackOutcomes(n: FlowNode, catalog: ActionCatalog | undefined): string[] | null {
  if (n.kind !== "action" || !catalog) return null;
  const action = actionOf(catalog, n.action);
  if (!action) return null;
  const routed = new Set(n.routedOutcomes ?? []);
  return action.outcomes.filter((o) => !routed.has(o));
}

/**
 * The routes a run can take: a step's fallback route is impossible when its outcome routes
 * handle every outcome its action can produce.
 */
export function liveEdges(g: FlowGraph, catalog?: ActionCatalog): FlowEdge[] {
  if (!catalog) return g.edges;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  return g.edges.filter((e) => {
    if (e.kind !== "next") return true;
    const n = byId.get(e.from);
    const left = n ? fallbackOutcomes(n, catalog) : null;
    return left === null || left.length > 0 || !n?.routedOutcomes?.length;
  });
}

/** The steps a run can reach from the entry. */
export function reachable(g: FlowGraph, catalog?: ActionCatalog): Set<string> {
  const ids = new Set(g.nodes.map((n) => n.id));
  const out = outgoing(g, liveEdges(g, catalog));
  const seen = new Set<string>();
  const stack = g.entry && ids.has(g.entry) ? [g.entry] : [];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of out.get(id) ?? []) if (ids.has(e.to) && !seen.has(e.to)) stack.push(e.to);
  }
  return seen;
}

/** The outcomes the flow can end with, from the reachable steps that end it. */
export function flowOutcomes(g: FlowGraph, catalog: ActionCatalog): Set<string> {
  return endings(g, catalog).outcomes;
}

/**
 * The flow's possible outcomes, and whether that list is complete: it is not when a step that
 * ends the flow runs an action the catalog does not know, or calls a sub-flow.
 */
export function endings(
  g: FlowGraph,
  catalog: ActionCatalog,
): { outcomes: Set<string>; complete: boolean } {
  const live = reachable(g, catalog);
  const out = outgoing(g, liveEdges(g, catalog));
  const result = new Set<string>();
  let complete = true;
  for (const n of g.nodes) {
    if (!live.has(n.id)) continue;
    if (n.kind === "outcome" && n.outcome) result.add(n.outcome);
    for (const e of (out.get(n.id) ?? []).filter((x) => x.to === END)) {
      if (e.kind === "on" && e.label) result.add(e.label);
      else if (n.kind === "action") {
        const left = fallbackOutcomes(n, catalog);
        if (left === null) complete = false;
        else for (const o of left) result.add(o);
      } else if (n.kind === "call") complete = false;
    }
  }
  return { outcomes: result, complete };
}

/**
 * The cycles a run can repeat without passing a loop step: strongly connected components of the
 * graph with loop steps taken out (a loop step bounds every repeat through it). Iterative, so a
 * long flow cannot overflow the stack.
 */
export function unboundedCycles(g: Pick<FlowGraph, "nodes">, edges: FlowEdge[]): string[][] {
  const loops = new Set(g.nodes.filter((n) => n.kind === "loop").map((n) => n.id));
  const ids = g.nodes.map((n) => n.id).filter((id) => !loops.has(id));
  const idSet = new Set(ids);
  const succ = new Map<string, string[]>();
  for (const e of edges) {
    if (!idSet.has(e.from) || !idSet.has(e.to)) continue;
    const list = succ.get(e.from) ?? [];
    list.push(e.to);
    succ.set(e.from, list);
  }
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const result: string[][] = [];
  for (const root of ids) {
    if (index.has(root)) continue;
    const work: { v: string; i: number }[] = [{ v: root, i: 0 }];
    index.set(root, counter);
    low.set(root, counter++);
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const frame = work[work.length - 1] as { v: string; i: number };
      const next = succ.get(frame.v) ?? [];
      if (frame.i < next.length) {
        const w = next[frame.i++] as string;
        if (!index.has(w)) {
          index.set(w, counter);
          low.set(w, counter++);
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) {
          low.set(frame.v, Math.min(low.get(frame.v) as number, index.get(w) as number));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent)
        low.set(parent.v, Math.min(low.get(parent.v) as number, low.get(frame.v) as number));
      if (low.get(frame.v) === index.get(frame.v)) {
        const comp: string[] = [];
        let w: string;
        do {
          w = stack.pop() as string;
          onStack.delete(w);
          comp.push(w);
        } while (w !== frame.v);
        const selfLoop = comp.length === 1 && (succ.get(frame.v) ?? []).includes(frame.v);
        if (comp.length > 1 || selfLoop) result.push(comp.reverse());
      }
    }
  }
  return result;
}

const at = (n: FlowNode, extra?: Partial<Issue>) => ({
  nodeId: n.id,
  pointer: n.pointer,
  ...extra,
});

/**
 * The checks every source shares: the flow has an entry; every route names a step; every step
 * is reachable and has a way out; every reachable step that runs an action maps to a catalog
 * action its role may run; outcome routes and expected outcomes are ones the flow can produce;
 * cycles pass through a bounded loop; parallel branches meet at a join; sub-flow calls name a
 * known flow and pin a range one of its versions satisfies.
 */
export function checkGraph(
  g: FlowGraph,
  ctx: Pick<ValidationContext, "catalog" | "knownFlows" | "satisfies">,
): Issue[] {
  const { catalog } = ctx;
  const issues: Issue[] = [];
  if (g.nodes.length === 0 || g.entry === null) {
    issues.push({
      code: "no-entry",
      severity: "error",
      message: "the flow has no step to start at",
      ...(g.stepsPointer !== undefined ? { pointer: g.stepsPointer } : {}),
    });
    return issues;
  }
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const edges = liveEdges(g, catalog);
  const out = outgoing(g, edges);
  const live = reachable(g, catalog);

  for (const e of g.edges) {
    if (e.to !== END && !byId.has(e.to)) {
      const from = byId.get(e.from);
      issues.push({
        code: "unknown-target",
        severity: "error",
        message: `step ${e.from} goes to ${e.to}, which is not a step`,
        ...(from ? at(from) : {}),
      });
    }
  }

  for (const n of g.nodes) {
    if (!live.has(n.id)) {
      issues.push({
        code: "unreachable",
        severity: "error",
        message: `step ${n.id} can never run: no route from ${g.entry} leads to it`,
        ...at(n),
      });
      continue;
    }
    const exits = out.get(n.id) ?? [];
    if (exits.length === 0 && n.kind !== "outcome") {
      issues.push({
        code: "dead-end",
        severity: "error",
        message: `step ${n.id} has no way out: route it to another step, to an outcome, or to the end`,
        ...at(n),
      });
    }
    if (n.kind === "action") {
      const action = actionOf(catalog, n.action);
      if (!action) {
        issues.push({
          code: "unknown-action",
          severity: "error",
          message: n.action
            ? `step ${n.id} runs ${n.action}, which ${whyNotCallable(catalog, n.action)}`
            : `step ${n.id} runs no action`,
          ...at(n),
        });
      } else {
        if (n.role && action.roles?.length && !action.roles.includes(n.role)) {
          issues.push({
            code: "role-not-allowed",
            severity: "error",
            message: `role ${n.role} may not run ${action.id} (allowed: ${action.roles.join(", ")})`,
            ...at(n),
          });
        }
        for (const o of n.routedOutcomes ?? []) {
          if (!action.outcomes.includes(o)) {
            issues.push({
              code: "unknown-outcome",
              severity: "error",
              message: `step ${n.id} routes outcome ${outcomeWords(o)}, which ${action.id} never gives (it gives ${action.outcomes.map(outcomeWords).join(", ")})`,
              ...at(n),
            });
          }
        }
      }
    }
    if (n.kind === "loop" && !(typeof n.maxIterations === "number" && n.maxIterations >= 1)) {
      issues.push({
        code: "unbounded-loop",
        severity: "error",
        message: `loop ${n.id} needs a maximum number of iterations`,
        ...at(n),
      });
    }
    if (n.kind === "loop" && exits.length > 0 && !exits.some((e) => e.kind !== "body")) {
      issues.push({
        code: "dead-end",
        severity: "error",
        message: `loop ${n.id} has no way out after its last iteration`,
        ...at(n),
      });
    }
    if (n.kind === "parallel") {
      for (const e of exits.filter((x) => x.kind === "fork")) {
        if (!meetsJoin(e.to, n.join, byId, out)) {
          issues.push({
            code: "unjoined-parallel",
            severity: "error",
            message: `branch ${e.to} of ${n.id} never reaches ${n.join ? `join ${n.join}` : "a join"}`,
            ...at(n),
          });
        }
      }
    }
    if (n.kind === "call") {
      issues.push(...checkCall(n, ctx));
    }
  }

  for (const comp of g.cyclesAllowed ? [] : unboundedCycles(g, edges)) {
    if (!comp.some((id) => live.has(id))) continue;
    const first = byId.get(comp[0] as string) as FlowNode;
    issues.push({
      code: "unbounded-cycle",
      severity: "error",
      message: `steps ${comp.join(" → ")} can repeat without a limit: put them inside a loop step`,
      ...at(first),
    });
  }

  const { outcomes, complete } = endings(g, catalog);
  for (const x of g.expectedOutcomes) {
    if (complete && !outcomes.has(x.outcome)) {
      issues.push({
        code: "missing-outcome",
        severity: "error",
        message: `outcome ${x.outcome} is expected, but the flow never ends with it (it can end with ${[...outcomes].sort().join(", ") || "no outcome"})`,
        pointer: x.pointer,
      });
    }
  }
  return issues;
}

/** Whether every path from `start` reaches the join (or, without one named, a join). */
function meetsJoin(
  start: string,
  join: string | undefined,
  byId: Map<string, FlowNode>,
  out: Map<string, FlowEdge[]>,
): boolean {
  const seen = new Set<string>();
  const stack = [start];
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    if (id === END) return false;
    const n = byId.get(id);
    if (!n) return false;
    if (n.kind === "join" && (join === undefined || n.id === join)) continue;
    const exits = out.get(id) ?? [];
    if (exits.length === 0) return false;
    for (const e of exits) stack.push(e.to);
  }
  return true;
}

function checkCall(
  n: FlowNode,
  {
    knownFlows: known,
    satisfies: inRange = satisfies,
  }: Pick<ValidationContext, "knownFlows" | "satisfies">,
): Issue[] {
  if (!n.callee) {
    return [
      { code: "unknown-flow", severity: "error", message: `step ${n.id} calls no flow`, ...at(n) },
    ];
  }
  if (n.calleeRange !== undefined && !validRange(n.calleeRange)) {
    return [
      {
        code: "unsatisfied-range",
        severity: "error",
        message: `step ${n.id} asks for version "${n.calleeRange}", which is not a range of versions, such as ^1.2`,
        ...at(n, { pointer: joinPointer(n.pointer, "range") }),
      },
    ];
  }
  if (!known) return [];
  const versions = known.get(n.callee);
  if (!versions) {
    return [
      {
        code: "unknown-flow",
        severity: "error",
        message: `step ${n.id} calls ${n.callee}, which is not a known flow`,
        ...at(n),
      },
    ];
  }
  if (n.calleeRange !== undefined) {
    const range = n.calleeRange;
    if (!versions.some((v) => parseVersion(v) && inRange(v, range))) {
      return [
        {
          code: "unsatisfied-range",
          severity: "error",
          message: `step ${n.id} asks for ${n.callee} ${range}, but its versions are ${versions.join(", ")}`,
          ...at(n, { pointer: joinPointer(n.pointer, "range") }),
        },
      ];
    }
  }
  return [];
}
