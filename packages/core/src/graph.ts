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

export function outgoing(g: FlowGraph): Map<string, FlowEdge[]> {
  const out = new Map<string, FlowEdge[]>();
  for (const e of g.edges) {
    const list = out.get(e.from) ?? [];
    list.push(e);
    out.set(e.from, list);
  }
  return out;
}

/** The steps a run can reach from the entry. */
export function reachable(g: FlowGraph): Set<string> {
  const ids = new Set(g.nodes.map((n) => n.id));
  const out = outgoing(g);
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
  const live = reachable(g);
  const out = outgoing(g);
  const result = new Set<string>();
  let complete = true;
  for (const n of g.nodes) {
    if (!live.has(n.id)) continue;
    if (n.kind === "outcome" && n.outcome) result.add(n.outcome);
    const ends = (out.get(n.id) ?? []).filter((e) => e.to === END);
    if (ends.length === 0) continue;
    const action = n.kind === "action" ? actionOf(catalog, n.action) : undefined;
    for (const e of ends) {
      if (e.kind === "on" && e.label) result.add(e.label);
      else if (action) for (const o of action.outcomes) result.add(o);
      else if (n.kind === "action" || n.kind === "call") complete = false;
    }
  }
  return { outcomes: result, complete };
}

/** Strongly connected components (Tarjan), for cycle checks. */
function components(g: FlowGraph): string[][] {
  const out = outgoing(g);
  const ids = new Set(g.nodes.map((n) => n.id));
  let index = 0;
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const on = new Set<string>();
  const stack: string[] = [];
  const result: string[][] = [];
  const visit = (v: string) => {
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    on.add(v);
    for (const e of out.get(v) ?? []) {
      if (!ids.has(e.to)) continue;
      if (!idx.has(e.to)) {
        visit(e.to);
        low.set(v, Math.min(low.get(v) as number, low.get(e.to) as number));
      } else if (on.has(e.to)) {
        low.set(v, Math.min(low.get(v) as number, idx.get(e.to) as number));
      }
    }
    if (low.get(v) === idx.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop() as string;
        on.delete(w);
        comp.push(w);
      } while (w !== v);
      result.push(comp);
    }
  };
  for (const n of g.nodes) if (!idx.has(n.id)) visit(n.id);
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
  ctx: Pick<ValidationContext, "catalog" | "knownFlows">,
): Issue[] {
  const { catalog } = ctx;
  const issues: Issue[] = [];
  if (g.nodes.length === 0 || g.entry === null) {
    issues.push({
      code: "no-entry",
      severity: "error",
      message: "the flow has no step to start at",
    });
    return issues;
  }
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const out = outgoing(g);
  const live = reachable(g);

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
            ? `step ${n.id} runs ${n.action}, which is not in the action catalog`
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
              message: `step ${n.id} routes outcome ${o}, which ${action.id} never produces (it produces ${action.outcomes.join(", ")})`,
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
      issues.push(...checkCall(n, ctx.knownFlows));
    }
  }

  for (const comp of components(g)) {
    const self = comp.length === 1 && g.edges.some((e) => e.from === comp[0] && e.to === comp[0]);
    if (comp.length < 2 && !self) continue;
    if (comp.some((id) => byId.get(id)?.kind === "loop")) continue;
    if (!comp.some((id) => live.has(id))) continue;
    const first = byId.get(comp[comp.length - 1] as string) as FlowNode;
    issues.push({
      code: "unbounded-cycle",
      severity: "error",
      message: `steps ${[...comp].reverse().join(" → ")} repeat with no bound: put the repeat inside a loop step`,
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
    const n = byId.get(id);
    if (!n) continue;
    if (n.kind === "join" && (join === undefined || n.id === join)) return true;
    for (const e of out.get(id) ?? []) stack.push(e.to);
  }
  return false;
}

function checkCall(n: FlowNode, known: ValidationContext["knownFlows"]): Issue[] {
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
        message: `step ${n.id} pins "${n.calleeRange}", which is not a version range`,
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
    if (!versions.some((v) => parseVersion(v) && satisfies(v, range))) {
      return [
        {
          code: "unsatisfied-range",
          severity: "error",
          message: `step ${n.id} pins ${n.callee}@${range}, but its versions are ${versions.join(", ")}`,
          ...at(n, { pointer: joinPointer(n.pointer, "range") }),
        },
      ];
    }
  }
  return [];
}
