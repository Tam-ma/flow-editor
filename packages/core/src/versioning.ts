import { featureWords } from "./field-words.ts";
import { typeWord } from "./fields.ts";
import { flowOutcomes, whyNotCallable } from "./graph.ts";
import type { ActionCatalog, FlowGraph, FlowNode, Issue } from "./model.ts";
import { type Bump, compareVersions, leastVersion, parseVersion, U32_MAX } from "./semver.ts";
import { type BumpFinding, type Need, verdictOf } from "./versions/model.ts";

/** What callers and runs depend on: a change here decides the size of a version bump. */
export interface FlowContract {
  inputs: ReadonlyMap<string, { type?: string; required: boolean }>;
  outcomes: Set<string>;
  /** Step id → what it is (`action:<id>`, `call:<flow>`, or the kind). */
  steps: ReadonlyMap<string, string>;
  triggers: string[];
  /** Each trigger's rule, as stable JSON, when the source has rules. */
  triggerRules: ReadonlyMap<string, string>;
}

export function contractOf(g: FlowGraph, catalog: ActionCatalog): FlowContract {
  // Maps: a step or an input may be called `constructor`.
  const inputs = Object.entries(g.params).map(
    ([name, p]) =>
      [name, { ...(p.type ? { type: p.type } : {}), required: p.default === undefined }] as const,
  );
  const steps = new Map<string, string>();
  for (const n of g.nodes) {
    const what =
      n.kind === "action"
        ? `action:${n.action ?? ""}`
        : n.kind === "call"
          ? `call:${n.callee ?? ""}`
          : n.kind;
    steps.set(n.id, what);
  }
  return {
    inputs: new Map(inputs),
    outcomes: flowOutcomes(g, catalog),
    steps,
    triggers: [...g.triggers].sort(),
    triggerRules: new Map(Object.entries(g.triggerRules ?? {})),
  };
}

const RANK: Record<Bump, number> = { none: 0, patch: 1, minor: 2, major: 3 };

/** Where a source's file has what the rules are about, as keys of its changes. */
export interface FindingPlaces {
  input(name: string): string;
  trigger(name: string): string;
  /** What a step does, when it is there in both versions. */
  step(id: string, before: FlowNode, after: FlowNode): string;
}

const PLACES: FindingPlaces = {
  input: (name) => `flow/params/${name}`,
  trigger: (name) => `flow/triggers/${name}`,
  step: (id, a, b) =>
    `step:${id}/${a.kind !== b.kind ? "kind" : a.kind === "call" ? "flow" : "action"}`,
};

/**
 * Why a change needs the bump it needs. Major: a changed or removed input, outcome, step id or
 * trigger, or a step that now does something else. Minor: added optional inputs, outcomes,
 * steps or triggers. Patch: any other change to the definition.
 */
/** A word of a type inside a sentence. */
const lowered = (word: string) =>
  /^[A-Z][a-z]/.test(word) ? word.charAt(0).toLowerCase() + word.slice(1) : word;

export function bumpFindings(
  before: FlowGraph,
  beforeCanonical: string,
  after: FlowGraph,
  afterCanonical: string,
  catalog: ActionCatalog,
  places: Partial<FindingPlaces> = {},
): BumpFinding[] {
  const a = contractOf(before, catalog);
  const b = contractOf(after, catalog);
  const at = { ...PLACES, ...places };
  const out: BumpFinding[] = [];
  const need = (bump: BumpFinding["bump"], reason: string, where?: string) =>
    out.push({ bump, reason, ...(where === undefined ? {} : { at: where }) });
  for (const [name, input] of a.inputs) {
    const now = b.inputs.get(name);
    const where = at.input(name);
    if (!now) need("major", `input ${name} was removed`, where);
    else if (now.type !== input.type) {
      need(
        "major",
        `input ${name} changed type from ${lowered(typeWord(input.type))} to ${lowered(typeWord(now.type))}`,
        `${where}/type`,
      );
    } else if (now.required && !input.required) {
      need("major", `input ${name} is now required`, `${where}/default`);
    } else if (!now.required && input.required) {
      need("minor", `input ${name} is now optional`, `${where}/default`);
    }
  }
  for (const [name, input] of b.inputs) {
    if (a.inputs.has(name)) continue;
    if (input.required) need("major", `required input ${name} was added`, at.input(name));
    else need("minor", `optional input ${name} was added`, at.input(name));
  }
  for (const o of a.outcomes) if (!b.outcomes.has(o)) need("major", `outcome ${o} was removed`);
  for (const o of b.outcomes) if (!a.outcomes.has(o)) need("minor", `outcome ${o} was added`);
  const nodeOf = (g: FlowGraph, id: string) => g.nodes.findLast((n) => n.id === id) as FlowNode;
  for (const [id, what] of a.steps) {
    const now = b.steps.get(id);
    if (now === undefined) need("major", `step ${id} was removed or renamed`, `step:${id}`);
    else if (now !== what) {
      const where = at.step(id, nodeOf(before, id), nodeOf(after, id));
      need("major", `step ${id} changed from ${what} to ${now}`, where);
    }
  }
  for (const id of b.steps.keys()) {
    if (!a.steps.has(id)) need("minor", `step ${id} was added`, `step:${id}`);
  }
  for (const t of a.triggers) {
    if (!b.triggers.includes(t)) need("major", `trigger ${t} was removed`, at.trigger(t));
  }
  for (const t of b.triggers) {
    if (!a.triggers.includes(t)) need("minor", `trigger ${t} was added`, at.trigger(t));
  }
  for (const t of a.triggers) {
    const was = a.triggerRules.get(t);
    const now = b.triggerRules.get(t);
    if (b.triggers.includes(t) && was !== undefined && now !== undefined && was !== now) {
      need("major", `trigger ${t}'s rule changed`, at.trigger(t));
    }
  }
  if (!out.length && beforeCanonical !== afterCanonical) need("patch", "the definition changed");
  return out;
}

/** The smallest bump a change needs, with the reasons of that size (see {@link bumpFindings}). */
export function requiredBump(
  before: FlowGraph,
  beforeCanonical: string,
  after: FlowGraph,
  afterCanonical: string,
  catalog: ActionCatalog,
): { bump: Bump; reasons: string[] } {
  return verdictOf(bumpFindings(before, beforeCanonical, after, afterCanonical, catalog));
}

export interface VersionedGraph {
  graph: FlowGraph;
  canonical: string;
}

/**
 * The version rules against the shipped (or last published) definition. `more` is what a source's
 * own rules find in the change.
 */
export function checkVersion(
  current: VersionedGraph,
  shipped: VersionedGraph | undefined,
  catalog: ActionCatalog,
  more: readonly BumpFinding[] = [],
  from: "published" | "previous" = "published",
): Issue[] {
  const pointer = "/version";
  const version = current.graph.version;
  if (!parseVersion(version)) {
    return [
      {
        code: "version-bump",
        severity: "error",
        message: `the version is ${version}: write three numbers, such as 1.4.0`,
        pointer,
      },
    ];
  }
  if (!shipped || !parseVersion(shipped.graph.version)) return [];
  const was = shipped.graph.version;
  const { bump, reasons } = verdictOf([
    ...bumpFindings(shipped.graph, shipped.canonical, current.graph, current.canonical, catalog),
    ...more,
  ]);
  const order = compareVersions(version, was);
  if (bump === "none") {
    if (order < 0) {
      return [
        {
          code: "version-bump",
          severity: "error",
          message: `version ${version} is older than the ${from} ${was}: versions only go up`,
          pointer,
        },
      ];
    }
    if (order > 0) {
      return [
        {
          code: "version-bump",
          severity: "warning",
          message: `the version went from ${was} to ${version}, but nothing that runs has changed`,
          pointer,
        },
      ];
    }
    return [];
  }
  const needed = leastVersion(was, bump);
  if (needed === null) {
    return [
      {
        code: "version-bump",
        severity: "error",
        message: `no higher version can follow the ${from} ${was}`,
        pointer,
      },
    ];
  }
  if (compareVersions(version, needed) >= 0) return [];
  return [
    {
      code: "version-bump",
      severity: "error",
      message: `this change needs version ${needed} or higher (now ${version}, ${from} ${was}): ${reasons.join("; ")}`,
      detail: `needs a ${bump} bump`,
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
    for (const name of Object.keys(n.params ?? {})) f.add(`param:${name}`);
  }
  if (Object.keys(g.params).length) f.add("field:params");
  if (Object.keys(g.limits).length) f.add("field:limits");
  for (const t of g.triggers) f.add(`trigger:${t}`);
  for (const x of g.features ?? []) f.add(x);
  return f;
}

/** The largest engine a source whose engines have parts can hold (.NET's `int`). */
const I32_MAX = 2147483647;

/**
 * The lowest engine that meets a `requires.engine` declaration, exactly `">=N"` (N a whole number,
 * no leading zero). With `parts`, as Brain's cell reads it, `">=N.M"` too: engines are whole and a
 * missing part counts as 0, so 1 meets `>=1.0`, and `>=1.1` needs 2.
 */
export function parseEngineRequirement(
  text: string,
  options: { parts?: boolean | undefined } = {},
): number | null {
  if (!options.parts) {
    const m = /^>=([1-9]\d*)$/.exec(text);
    const n = m ? Number(m[1]) : null;
    return n !== null && n <= U32_MAX ? n : null;
  }
  if (!/^>=[1-9]\d*(\.\d+)*$/.test(text)) return null;
  const [first = 0, ...rest] = text.slice(2).split(".").map(Number);
  if ([first, ...rest].some((n) => n > I32_MAX)) return null;
  return rest.some((n) => n > 0) ? Math.min(first + 1, I32_MAX) : first;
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
    const v = Object.hasOwn(table, feature) ? table[feature] : undefined;
    if (v === undefined) continue;
    if (version === null || v > version) {
      version = v;
      because = [feature];
    } else if (v === version) because.push(feature);
  }
  return version === null ? null : { version, because: because.sort() };
}

/**
 * The engine a flow needs, for its history and the releases that run it: what it declares. Where
 * that is missing, cannot be read or is less than what its features need, it is the lowest that
 * has those, and says why it is not to be relied on.
 */
export function engineNeeds(g: FlowGraph, catalog: ActionCatalog): Need[] {
  const { engine } = catalog;
  const written = g.requires?.engine;
  const declared = written === undefined ? null : parseEngineRequirement(written, engine);
  if (!engine && declared === null) return [];
  const uses = requiredEngine(g, catalog);
  const least = Math.max(uses?.version ?? 0, engine?.baseline ?? 0, declared ?? 0);
  const because =
    uses && uses.because.length <= 3
      ? ` (it uses ${uses.because.map((f) => featureWords(f, catalog)).join(", ")})`
      : "";
  const kinds = supportedKinds(catalog);
  const strange = g.nodes.find(
    (n) =>
      (kinds && !kinds.has(n.kind)) ||
      (n.kind === "action" && !catalog.actions.some((a) => a.id === n.action)),
  );
  const doubt =
    written !== undefined && declared === null
      ? `The engine it asks for is written "${written}", which cannot be read`
      : declared !== null && uses && declared < uses.version
        ? `It says engine ${declared}, but what it uses needs engine ${uses.version}${because}`
        : declared === null && uses && uses.version > (engine?.baseline ?? 0)
          ? `It does not say that it needs engine ${uses.version}${because}`
          : strange
            ? strange.kind === "action" && strange.action
              ? `Its step ${strange.id} is ${strange.action}, which ${whyNotCallable(catalog, strange.action)}`
              : `Its step ${strange.id} is ${strange.kind}, a kind of step that is not known here`
            : undefined;
  return [
    {
      name: "engine",
      least: String(least),
      declared: written !== undefined,
      ...(doubt === undefined ? {} : { doubt }),
    },
  ];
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
      message: `step ${n.id} is a ${n.kind} step, which no engine runs (they run: ${[...kinds].sort().join(", ")})`,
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
  const uses = need.because.map((f) => featureWords(f, catalog)).join(", ");
  const written = g.requires?.engine;
  const declared =
    written === undefined ? engine.baseline : parseEngineRequirement(written, engine);
  if (declared === null) {
    issues.push({
      code: "engine-too-low",
      severity: "error",
      message: `the engine it needs is written "${written}": write it as ">=2"${engine.parts ? ' or ">=2.1"' : ""}`,
      pointer,
    });
  } else if (declared < need.version) {
    issues.push({
      code: "engine-too-low",
      severity: "error",
      message:
        written === undefined
          ? `the flow must say that it needs engine ">=${need.version}", as it uses ${uses}`
          : `the flow says it needs engine ${written}, but it uses ${uses}, which need engine ${need.version}`,
      pointer,
    });
  }
  return issues;
}
