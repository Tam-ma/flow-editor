import { flowOutcomes } from "./graph.ts";
import type { ActionCatalog, FlowGraph, Issue } from "./model.ts";
import { type Bump, bumpVersion, compareVersions, parseVersion, U32_MAX } from "./semver.ts";

/** What callers and runs depend on: a change here decides the size of a version bump. */
export interface FlowContract {
  inputs: Record<string, { type?: string; required: boolean }>;
  outcomes: Set<string>;
  /** Step id → what it is (`action:<id>`, `call:<flow>`, or the kind). */
  steps: Record<string, string>;
  triggers: string[];
  /** Each trigger's rule, as stable JSON, when the source has rules. */
  triggerRules: Record<string, string>;
}

export function contractOf(g: FlowGraph, catalog: ActionCatalog): FlowContract {
  const inputs: FlowContract["inputs"] = {};
  for (const [name, p] of Object.entries(g.params)) {
    inputs[name] = { ...(p.type ? { type: p.type } : {}), required: p.default === undefined };
  }
  const steps: Record<string, string> = {};
  for (const n of g.nodes) {
    steps[n.id] =
      n.kind === "action"
        ? `action:${n.action ?? ""}`
        : n.kind === "call"
          ? `call:${n.callee ?? ""}`
          : n.kind;
  }
  return {
    inputs,
    outcomes: flowOutcomes(g, catalog),
    steps,
    triggers: [...g.triggers].sort(),
    triggerRules: { ...(g.triggerRules ?? {}) },
  };
}

const RANK: Record<Bump, number> = { none: 0, patch: 1, minor: 2, major: 3 };

/**
 * The smallest bump a change needs. Major: a changed or removed input, outcome, step id or
 * trigger, or a step that now does something else. Minor: added optional inputs, outcomes,
 * steps or triggers. Patch: any other change to the definition.
 */
export function requiredBump(
  before: FlowGraph,
  beforeCanonical: string,
  after: FlowGraph,
  afterCanonical: string,
  catalog: ActionCatalog,
): { bump: Bump; reasons: string[] } {
  const a = contractOf(before, catalog);
  const b = contractOf(after, catalog);
  const major: string[] = [];
  const minor: string[] = [];
  for (const [name, input] of Object.entries(a.inputs)) {
    const now = b.inputs[name];
    if (!now) major.push(`input ${name} was removed`);
    else if (now.type !== input.type)
      major.push(`input ${name} changed type from ${input.type ?? "any"} to ${now.type ?? "any"}`);
    else if (now.required && !input.required) major.push(`input ${name} is now required`);
    else if (!now.required && input.required) minor.push(`input ${name} is now optional`);
  }
  for (const [name, input] of Object.entries(b.inputs)) {
    if (a.inputs[name]) continue;
    if (input.required) major.push(`required input ${name} was added`);
    else minor.push(`optional input ${name} was added`);
  }
  for (const o of a.outcomes) if (!b.outcomes.has(o)) major.push(`outcome ${o} was removed`);
  for (const o of b.outcomes) if (!a.outcomes.has(o)) minor.push(`outcome ${o} was added`);
  for (const [id, what] of Object.entries(a.steps)) {
    const now = b.steps[id];
    if (now === undefined) major.push(`step ${id} was removed or renamed`);
    else if (now !== what) major.push(`step ${id} changed from ${what} to ${now}`);
  }
  for (const id of Object.keys(b.steps)) if (!(id in a.steps)) minor.push(`step ${id} was added`);
  for (const t of a.triggers) if (!b.triggers.includes(t)) major.push(`trigger ${t} was removed`);
  for (const t of b.triggers) if (!a.triggers.includes(t)) minor.push(`trigger ${t} was added`);
  for (const t of a.triggers) {
    const was = a.triggerRules[t];
    const now = b.triggerRules[t];
    if (b.triggers.includes(t) && was !== undefined && now !== undefined && was !== now) {
      major.push(`trigger ${t}'s rule changed`);
    }
  }
  if (major.length) return { bump: "major", reasons: major };
  if (minor.length) return { bump: "minor", reasons: minor };
  if (beforeCanonical !== afterCanonical)
    return { bump: "patch", reasons: ["the definition changed"] };
  return { bump: "none", reasons: [] };
}

export interface VersionedGraph {
  graph: FlowGraph;
  canonical: string;
}

/** The version rules against the shipped (or last published) definition. */
export function checkVersion(
  current: VersionedGraph,
  shipped: VersionedGraph | undefined,
  catalog: ActionCatalog,
): Issue[] {
  const pointer = "/version";
  const version = current.graph.version;
  if (!parseVersion(version)) {
    return [
      {
        code: "version-bump",
        severity: "error",
        message: `version ${version} is not major.minor.patch`,
        pointer,
      },
    ];
  }
  if (!shipped || !parseVersion(shipped.graph.version)) return [];
  const was = shipped.graph.version;
  const { bump, reasons } = requiredBump(
    shipped.graph,
    shipped.canonical,
    current.graph,
    current.canonical,
    catalog,
  );
  const order = compareVersions(version, was);
  if (bump === "none") {
    if (order < 0) {
      return [
        {
          code: "version-bump",
          severity: "error",
          message: `version ${version} is older than the shipped ${was}: versions only go up`,
          pointer,
        },
      ];
    }
    if (order > 0) {
      return [
        {
          code: "version-bump",
          severity: "warning",
          message: `version moved from ${was} to ${version}, but nothing that runs changed`,
          pointer,
        },
      ];
    }
    return [];
  }
  const needed = bumpVersion(was, bump);
  if (needed === null) {
    return [
      {
        code: "version-bump",
        severity: "error",
        message: `the shipped version ${was} cannot take a ${bump} bump`,
        pointer,
      },
    ];
  }
  if (compareVersions(version, needed) >= 0) return [];
  return [
    {
      code: "version-bump",
      severity: "error",
      message: `this change needs a ${bump} bump, to ${needed} or later (now ${version}, shipped ${was}): ${reasons.join("; ")}`,
      pointer,
    },
  ];
}

export const bumpRank = (b: Bump) => RANK[b];

/** The features a flow uses, as the catalog's engine table names them. */
export function featuresOf(g: FlowGraph): Set<string> {
  const f = new Set<string>();
  for (const n of g.nodes) {
    f.add(`kind:${n.kind}`);
    if (n.action) f.add(`action:${n.action}`);
    if (n.retry) f.add("field:retry");
    if (n.role) f.add("field:role");
  }
  if (Object.keys(g.params).length) f.add("field:params");
  if (Object.keys(g.limits).length) f.add("field:limits");
  for (const x of g.features ?? []) f.add(x);
  return f;
}

/** Reads a `requires.engine` declaration, exactly `">=N"` (N a whole number, no leading zero). */
export function parseEngineRequirement(text: string): number | null {
  const m = /^>=([1-9]\d*)$/.exec(text);
  const n = m ? Number(m[1]) : null;
  return n !== null && n <= U32_MAX ? n : null;
}

/** The lowest engine that runs every feature the flow uses, with the features that set it. */
export function requiredEngine(
  g: FlowGraph,
  catalog: ActionCatalog,
): { version: number; because: string[] } | null {
  const table = catalog.engine?.features;
  if (!table) return null;
  let version: number | null = null;
  let because: string[] = [];
  for (const feature of featuresOf(g)) {
    const v = table[feature];
    if (v === undefined) continue;
    if (version === null || v > version) {
      version = v;
      because = [feature];
    } else if (v === version) because.push(feature);
  }
  return version === null ? null : { version, because: because.sort() };
}

/** The step kinds the engine runs, when the catalog says. */
export function supportedKinds(catalog: ActionCatalog): Set<string> | null {
  const table = catalog.engine?.features;
  if (!table) return null;
  return new Set(
    Object.keys(table)
      .filter((f) => f.startsWith("kind:"))
      .map((f) => f.slice(5)),
  );
}

/** Every step kind is one the engine runs. */
export function checkKinds(g: FlowGraph, catalog: ActionCatalog): Issue[] {
  const kinds = supportedKinds(catalog);
  if (!kinds) return [];
  return g.nodes
    .filter((n) => !kinds.has(n.kind))
    .map((n) => ({
      code: "unsupported-kind",
      severity: "error",
      message: `step ${n.id} is a ${n.kind} step, which no engine version runs (supported: ${[...kinds].sort().join(", ")})`,
      nodeId: n.id,
      pointer: n.pointer,
    }));
}

/**
 * Every step kind is one the engine runs, and a declared `requires.engine` is at least what the
 * flow's features need (no declaration means the baseline engine).
 */
export function checkEngine(g: FlowGraph, catalog: ActionCatalog): Issue[] {
  const engine = catalog.engine;
  if (!engine) return [];
  const issues = checkKinds(g, catalog);
  const need = requiredEngine(g, catalog);
  if (!need) return issues;
  const pointer = g.requires?.pointer ?? "";
  const written = g.requires?.engine;
  const declared = written === undefined ? engine.baseline : parseEngineRequirement(written);
  if (declared === null) {
    issues.push({
      code: "engine-too-low",
      severity: "error",
      message: `requires.engine is "${written}": write it as ">=N"`,
      pointer,
    });
  } else if (declared < need.version) {
    issues.push({
      code: "engine-too-low",
      severity: "error",
      message:
        written === undefined
          ? `the flow must declare requires.engine ">=${need.version}" (it uses ${need.because.join(", ")})`
          : `requires.engine is ${written}, but the flow uses ${need.because.join(", ")}, which need engine ${need.version}`,
      pointer,
    });
  }
  return issues;
}
