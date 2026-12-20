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

/** Stands for a parameter given at run time (it has no default). */
export const RUNTIME = Symbol("runtime parameter");

export interface Resolved {
  value: unknown;
  /** Parameters referred to that the flow does not declare. */
  missing: string[];
  /** JSON pointers (relative to the value) that hold a run-time parameter. */
  runtime: string[];
}

/**
 * Replaces each `{ "$param": name }` with the parameter's default, or with {@link RUNTIME} when the
 * parameter has none (its value comes when the flow starts).
 */
export function resolveParams(value: unknown, g: FlowGraph): Resolved {
  const missing: string[] = [];
  const runtime: string[] = [];
  const walk = (v: unknown, at: string): unknown => {
    if (isRef(v)) {
      const p = g.params[v.$param];
      if (!p) {
        missing.push(v.$param);
        return undefined;
      }
      if (p.default === undefined) {
        runtime.push(at);
        return RUNTIME;
      }
      return p.default;
    }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, joinPointer(at, i)));
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, walk(x, joinPointer(at, k))]),
      );
    }
    return v;
  };
  return { value: walk(value, ""), missing, runtime };
}

/** The characters a floor's `chars` allows, as a test of one character. */
function charTest(chars: string): (c: string) => boolean {
  const ranges: [number, number][] = [];
  for (const token of chars.split(" ").filter(Boolean)) {
    if (/^.-.$/u.test(token) && token.length === 3) {
      ranges.push([token.charCodeAt(0), token.charCodeAt(2)]);
    } else {
      for (const c of token) ranges.push([c.codePointAt(0) as number, c.codePointAt(0) as number]);
    }
  }
  return (c) => {
    const code = c.codePointAt(0) as number;
    return ranges.some(([lo, hi]) => code >= lo && code <= hi);
  };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * Whether `value` keeps within floor `f`: null when it does, else the issue (at `pointer`, about
 * `what`). A number is held to `min` and `max` (0 always passes where zero means unbounded), a
 * list to its item count, text to its length and characters. A value given at run time
 * ({@link RUNTIME}) is not known here, and passes.
 */
export function checkBound(
  f: Floor,
  value: unknown,
  pointer: string,
  what: string,
  n?: FlowNode,
): Issue | null {
  if (value === RUNTIME) return null; // the code floor still applies at run time
  const base = {
    code: "loosened-floor" as const,
    severity: "error" as const,
    pointer,
    ...(n ? { nodeId: n.id } : {}),
  };
  const fail = (message: string): Issue => ({ ...base, message });
  const items = f.minItems !== undefined || f.maxItems !== undefined;
  const text =
    f.minChars !== undefined ||
    f.maxChars !== undefined ||
    f.minBytes !== undefined ||
    f.maxBytes !== undefined ||
    f.chars !== undefined;
  if (items) {
    if (!Array.isArray(value)) return fail(`${what} must be a list: a code floor applies to it`);
    if (f.maxItems !== undefined && value.length > f.maxItems)
      return fail(
        `${what} has ${plural(value.length, "item")}; the code allows at most ${f.maxItems}`,
      );
    if (f.minItems !== undefined && value.length < f.minItems)
      return fail(
        `${what} has ${plural(value.length, "item")}; the code needs at least ${f.minItems}`,
      );
    return null;
  }
  if (text) {
    if (typeof value !== "string") return fail(`${what} must be text: a code floor applies to it`);
    const chars = [...value].length;
    if (f.maxChars !== undefined && chars > f.maxChars)
      return fail(
        `${what} has ${plural(chars, "character")}; the code allows at most ${f.maxChars} characters`,
      );
    if (f.minChars !== undefined && chars < f.minChars)
      return fail(
        `${what} has ${plural(chars, "character")}; the code needs at least ${plural(f.minChars, "character")}`,
      );
    const bytes = new TextEncoder().encode(value).length;
    if (f.maxBytes !== undefined && bytes > f.maxBytes)
      return fail(
        `${what} is ${plural(bytes, "byte")} long; the code allows at most ${f.maxBytes} bytes`,
      );
    if (f.minBytes !== undefined && bytes < f.minBytes)
      return fail(
        `${what} is ${plural(bytes, "byte")} long; the code needs at least ${plural(f.minBytes, "byte")}`,
      );
    if (f.chars !== undefined) {
      const ok = charTest(f.chars);
      const bad = [...value].find((c) => !ok(c));
      if (bad !== undefined)
        return fail(`${what} has ${JSON.stringify(bad)}; the code allows only ${f.chars}`);
    }
    return null;
  }
  if (typeof value !== "number" || Number.isNaN(value)) {
    return fail(`${what} must be a number: a code floor applies to it`);
  }
  if (value === 0 && f.zero === "unbounded") return null;
  if (f.max !== undefined && value > f.max) {
    return fail(
      `${what} is ${value}, above the code ceiling of ${f.max}: a flow can tighten a floor, never loosen it`,
    );
  }
  if (f.min !== undefined && value < f.min) {
    return fail(
      `${what} is ${value}, below the code floor of ${f.min}${f.zero === "unbounded" ? " (0 means no bound)" : ""}: a flow can tighten a floor, never loosen it`,
    );
  }
  return null;
}

const paramsPointer = (n: FlowNode) => n.paramsPointer ?? joinPointer(n.pointer, "params");
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Every value a code floor applies to tightens it, never loosens it; every reference is declared. */
export function checkFloors(g: FlowGraph, catalog: ActionCatalog): Issue[] {
  const issues: Issue[] = [];
  for (const f of catalog.flowFloors) {
    if (f.param in g.limits) {
      const issue = checkBound(
        f,
        g.limits[f.param],
        joinPointer(g.limitsPointer ?? "/limits", f.param),
        `limit ${f.param}`,
      );
      if (issue) issues.push(issue);
    }
  }
  const loopFloor = catalog.flowFloors.find((f) => f.param === "max_iterations");
  for (const n of g.nodes) {
    if (n.kind === "loop" && loopFloor && n.maxIterations !== undefined) {
      const issue = checkBound(
        loopFloor,
        n.maxIterations,
        joinPointer(n.pointer, "max_iterations"),
        `loop ${n.id}'s max_iterations`,
        n,
      );
      if (issue) issues.push(issue);
    }
    if (n.params === undefined) continue;
    const resolved = resolveParams(n.params, g);
    for (const name of resolved.missing) {
      issues.push({
        code: "unknown-param",
        severity: "error",
        message: `step ${n.id} refers to parameter ${name}, which the flow does not declare`,
        nodeId: n.id,
        pointer: paramsPointer(n),
      });
    }
    const action = n.kind === "action" ? actionOf(catalog, n.action) : undefined;
    if (!action || resolved.missing.length || !isObject(resolved.value)) continue;
    const values = resolved.value;
    for (const f of action.floors) {
      if (!(f.param in values)) continue;
      const issue = checkBound(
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

const TYPE_SCHEMA: Record<string, object> = {
  string: { type: "string" },
  integer: { type: "integer" },
  number: { type: "number" },
  boolean: { type: "boolean" },
  array: { type: "array" },
  object: { type: "object" },
};

/**
 * Each flow parameter's default has its declared type, and each reachable action step's
 * parameters are what its action takes. A run-time parameter's value is not known here, so it is
 * not checked against the action's inputs.
 */
export function checkParams(g: FlowGraph, catalog: ActionCatalog): Issue[] {
  const issues: Issue[] = [];
  for (const [name, p] of Object.entries(g.params)) {
    const schema = p.type ? TYPE_SCHEMA[p.type] : undefined;
    if (!schema || p.default === undefined) continue;
    const at = joinPointer(p.pointer ?? joinPointer("/params", name), "default");
    for (const issue of checkSchema(schema, p.default, at, "bad-params")) {
      issues.push({ ...issue, message: `parameter ${name}'s default ${issue.message}` });
    }
  }
  const live = reachable(g, catalog);
  for (const n of g.nodes) {
    if (n.kind !== "action" || !live.has(n.id)) continue;
    const action = actionOf(catalog, n.action);
    if (!action) continue;
    const resolved = resolveParams(n.params ?? {}, g);
    if (resolved.missing.length) continue; // reported by checkFloors
    const base = paramsPointer(n);
    const runtime = new Set(resolved.runtime);
    for (const issue of checkSchema(action.inputs, resolved.value, base, "bad-params")) {
      const rel = (issue.pointer ?? base).slice(base.length);
      if ([...runtime].some((r) => rel === r || rel.startsWith(`${r}/`))) continue;
      issues.push({ ...issue, nodeId: n.id, message: `step ${n.id}: ${issue.message}` });
    }
  }
  return issues;
}
