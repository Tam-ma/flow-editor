import { actionOf, reachable } from "./graph.ts";
import { joinPointer } from "./locate.ts";
import type { ActionCatalog, Floor, FlowGraph, FlowNode, Issue } from "./model.ts";
import { checkSchema } from "./schema.ts";

const isRef = (v: unknown): v is { $param: string } =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  Object.keys(v).length === 1 &&
  typeof (v as { $param?: unknown }).$param === "string";

type Resolved = { ok: true; value: unknown } | { ok: false; missing: string[] };

/** Replaces each `{ "$param": name }` with the parameter's default. */
export function resolveParams(value: unknown, g: FlowGraph): Resolved {
  const missing: string[] = [];
  const walk = (v: unknown): unknown => {
    if (isRef(v)) {
      const p = g.params[v.$param];
      if (!p) {
        missing.push(v.$param);
        return undefined;
      }
      return p.default;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    }
    return v;
  };
  const value2 = walk(value);
  return missing.length ? { ok: false, missing } : { ok: true, value: value2 };
}

function floorIssue(
  f: Floor,
  value: unknown,
  pointer: string,
  what: string,
  n?: FlowNode,
): Issue | null {
  const base = {
    code: "loosened-floor" as const,
    severity: "error" as const,
    pointer,
    ...(n ? { nodeId: n.id } : {}),
  };
  if (typeof value !== "number" || Number.isNaN(value)) {
    return { ...base, message: `${what} must be a number: a code floor applies to it` };
  }
  if (f.max !== undefined && value > f.max) {
    return {
      ...base,
      message: `${what} is ${value}, above the code ceiling of ${f.max}: a flow can tighten a floor, never loosen it`,
    };
  }
  if (f.min !== undefined && value < f.min) {
    return {
      ...base,
      message: `${what} is ${value}, below the code floor of ${f.min}: a flow can tighten a floor, never loosen it`,
    };
  }
  return null;
}

const paramsPointer = (n: FlowNode) => n.paramsPointer ?? joinPointer(n.pointer, "params");

/** Every value a code floor applies to tightens it, never loosens it. */
export function checkFloors(g: FlowGraph, catalog: ActionCatalog): Issue[] {
  const issues: Issue[] = [];
  for (const f of catalog.flowFloors) {
    if (f.param in g.limits) {
      const issue = floorIssue(
        f,
        g.limits[f.param],
        joinPointer("/limits", f.param),
        `limit ${f.param}`,
      );
      if (issue) issues.push(issue);
    }
  }
  const loopFloor = catalog.flowFloors.find((f) => f.param === "max_iterations");
  for (const n of g.nodes) {
    if (n.kind === "loop" && loopFloor && n.maxIterations !== undefined) {
      const issue = floorIssue(
        loopFloor,
        n.maxIterations,
        joinPointer(n.pointer, "max_iterations"),
        `loop ${n.id}'s max_iterations`,
        n,
      );
      if (issue) issues.push(issue);
    }
    const action = n.kind === "action" ? actionOf(catalog, n.action) : undefined;
    if (!action || !n.params) continue;
    const resolved = resolveParams(n.params, g);
    if (!resolved.ok) {
      for (const name of resolved.missing) {
        issues.push({
          code: "unknown-param",
          severity: "error",
          message: `step ${n.id} refers to parameter ${name}, which the flow does not declare`,
          nodeId: n.id,
          pointer: paramsPointer(n),
        });
      }
      continue;
    }
    const values = resolved.value as Record<string, unknown>;
    for (const f of action.floors) {
      if (!(f.param in values)) continue;
      const issue = floorIssue(
        f,
        values[f.param],
        joinPointer(paramsPointer(n), f.param),
        `step ${n.id}'s ${f.param}`,
        n,
      );
      if (issue) issues.push(issue);
    }
  }
  return issues;
}

/** Each reachable action step's parameters are what its action takes. */
export function checkParams(g: FlowGraph, catalog: ActionCatalog): Issue[] {
  const live = reachable(g);
  const issues: Issue[] = [];
  for (const n of g.nodes) {
    if (n.kind !== "action" || !live.has(n.id)) continue;
    const action = actionOf(catalog, n.action);
    if (!action) continue;
    const resolved = resolveParams(n.params ?? {}, g);
    if (!resolved.ok) continue; // reported by checkFloors
    for (const issue of checkSchema(
      action.inputs,
      resolved.value,
      paramsPointer(n),
      "bad-params",
    )) {
      issues.push({ ...issue, nodeId: n.id, message: `step ${n.id}: ${issue.message}` });
    }
  }
  return issues;
}
