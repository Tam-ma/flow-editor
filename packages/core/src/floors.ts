import { fieldTitle, fieldValue } from "./field-words.ts";
import { actionOf, reachable } from "./graph.ts";
import { joinPointer } from "./locate.ts";
import type { ActionCatalog, Floor, FlowGraph, FlowNode, Issue } from "./model.ts";
import { checkSchema } from "./schema.ts";
import { TYPE_SCHEMAS } from "./type-schemas.ts";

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
 * Replaces each `{ "$param": name }` with the parameter's default, or with `standIn` when the
 * parameter has none (its value comes when the flow starts).
 */
export function resolveParams(value: unknown, g: FlowGraph, standIn: unknown = RUNTIME): Resolved {
  const missing: string[] = [];
  const runtime: string[] = [];
  const walk = (v: unknown, at: string): unknown => {
    if (isRef(v)) {
      const p = Object.hasOwn(g.params, v.$param) ? g.params[v.$param] : undefined;
      if (!p) {
        missing.push(v.$param);
        return undefined;
      }
      if (p.default === undefined) {
        runtime.push(at);
        return standIn;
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

/** The bounds a floor can have, from below and from above. */
export const LEAST = ["min", "minItems", "minChars", "minBytes"] as const;
export const MOST = ["max", "maxItems", "maxChars", "maxBytes"] as const;

/** The floor on a parameter: every bound the list gives it, the tightest of each. */
export function floorOn(floors: readonly Floor[], param: string): Floor | undefined {
  const [first, ...more] = floors.filter((f) => f.param === param);
  if (!first || !more.length) return first;
  const out: Floor = { ...first };
  for (const f of more) {
    for (const k of LEAST) if (f[k] !== undefined) out[k] = Math.max(f[k], out[k] ?? f[k]);
    for (const k of MOST) if (f[k] !== undefined) out[k] = Math.min(f[k], out[k] ?? f[k]);
    out.note ??= f.note;
    out.chars ??= f.chars;
    // 0 is free of every bound only when each one says so.
    if (f.zero === undefined) delete out.zero;
    // The same for "not set"; the fewest numbers any floor lets through.
    if (f.unset === undefined) delete out.unset;
    else if (out.unset) out.unset = { below: Math.min(out.unset.below, f.unset.below) };
  }
  return out;
}

/** Why a list of floors cannot be used: one that bounds nothing, or that nothing can keep to. */
export function floorProblems(floors: readonly Floor[], what: (param: string) => string): string[] {
  const unbound = floors.filter(
    (f) => f.chars === undefined && [...LEAST, ...MOST].every((k) => f[k] === undefined),
  );
  const out = unbound.map((f) => `${what(f.param)} sets no bound (max or min)`);
  for (const param of new Set(floors.map((f) => f.param))) {
    const f = floorOn(floors, param)!;
    LEAST.forEach((least, i) => {
      const most = MOST[i]!;
      const [lo, hi] = [f[least], f[most]];
      if (lo === undefined || hi === undefined || lo <= hi) return;
      out.push(`${what(param)} allows nothing: its ${least} ${lo} is above its ${most} ${hi}`);
    });
  }
  return out;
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
  // The words of a field begin the sentence.
  what = what.charAt(0).toUpperCase() + what.slice(1);
  const said = (n: number) => fieldValue(f.param, n);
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
    if (!Array.isArray(value)) return fail(`${what} must be a list, as its length is limited`);
    if (f.maxItems !== undefined && value.length > f.maxItems)
      return fail(`${what} has ${plural(value.length, "item")}; at most ${f.maxItems} are allowed`);
    if (f.minItems !== undefined && value.length < f.minItems)
      return fail(`${what} has ${plural(value.length, "item")}; at least ${f.minItems} are needed`);
    return null;
  }
  if (text) {
    if (typeof value !== "string") return fail(`${what} must be text, as its length is limited`);
    const chars = [...value].length;
    if (f.maxChars !== undefined && chars > f.maxChars)
      return fail(
        `${what} has ${plural(chars, "character")}; at most ${f.maxChars} characters are allowed`,
      );
    if (f.minChars !== undefined && chars < f.minChars)
      return fail(
        `${what} has ${plural(chars, "character")}; at least ${plural(f.minChars, "character")} are needed`,
      );
    const bytes = new TextEncoder().encode(value).length;
    if (f.maxBytes !== undefined && bytes > f.maxBytes)
      return fail(
        `${what} is ${plural(bytes, "byte")} long; at most ${f.maxBytes} bytes are allowed`,
      );
    if (f.minBytes !== undefined && bytes < f.minBytes)
      return fail(
        `${what} is ${plural(bytes, "byte")} long; at least ${plural(f.minBytes, "byte")} are needed`,
      );
    if (f.chars !== undefined) {
      const ok = charTest(f.chars);
      const bad = [...value].find((c) => !ok(c));
      if (bad !== undefined)
        return fail(`${what} has ${JSON.stringify(bad)}; only these are allowed: ${f.chars}`);
    }
    return null;
  }
  if (typeof value !== "number" || Number.isNaN(value)) {
    return fail(`${what} must be a number, as it is limited`);
  }
  if (value === 0 && f.zero === "unbounded") return null;
  if (f.unset !== undefined && value < f.unset.below) return null;
  if (f.max !== undefined && value > f.max) {
    return fail(`${what}, ${said(value)}, is above what the app allows, ${said(f.max)}`);
  }
  if (f.min !== undefined && value < f.min) {
    return fail(
      `${what}, ${said(value)}, is below what the app needs, ${said(f.min)}${f.zero === "unbounded" ? " (0 means no limit)" : ""}`,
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
    if (Object.hasOwn(g.limits, f.param)) {
      const issue = checkBound(
        f,
        g.limits[f.param],
        joinPointer(g.limitsPointer ?? "/limits", f.param),
        fieldTitle(f.param),
      );
      if (issue) issues.push(issue);
    }
  }
  const loopFloor = floorOn(catalog.flowFloors, "max_iterations");
  for (const n of g.nodes) {
    if (n.kind === "loop" && loopFloor && n.maxIterations !== undefined) {
      const issue = checkBound(
        loopFloor,
        n.maxIterations,
        joinPointer(n.pointer, "max_iterations"),
        `${fieldTitle("max_iterations")} of loop ${n.id}`,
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
      if (!Object.hasOwn(values, f.param)) continue;
      const issue = checkBound(
        f,
        values[f.param],
        joinPointer(paramsPointer(n), f.param),
        `${fieldTitle(f.param)} of step ${n.id}`,
        n,
      );
      if (issue) issues.push(issue);
    }
  }
  return issues;
}

/**
 * Each flow parameter's default has its declared type, and each reachable action step's
 * parameters are what its action takes. A run-time parameter's value is not known here, so only
 * what is wrong whatever it turns out to be is reported.
 */
export function checkParams(g: FlowGraph, catalog: ActionCatalog): Issue[] {
  const issues: Issue[] = [];
  for (const [name, p] of Object.entries(g.params)) {
    const known = p.type !== undefined && Object.hasOwn(TYPE_SCHEMAS, p.type);
    const schema = known ? TYPE_SCHEMAS[p.type as string] : undefined;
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
    const resolved = resolveParams(n.params ?? {}, g, null);
    if (resolved.missing.length) continue; // reported by checkFloors
    for (const issue of checkSchema(
      action.inputs,
      resolved.value,
      paramsPointer(n),
      "bad-params",
      resolved.runtime,
    )) {
      issues.push({ ...issue, nodeId: n.id, message: `step ${n.id}: ${issue.message}` });
    }
  }
  return issues;
}
