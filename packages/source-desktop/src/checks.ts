/** What Desktop's loader and `tamma flow check` refuse that the shared checks do not look at. */
import {
  type ActionCatalog,
  actionOf,
  type BumpFinding,
  diffGraphs,
  type FlowGraph,
  type Issue,
  joinPointer,
  parseEngineRequirement,
  parseVersion,
  satisfies,
  triggersOf,
  U32_MAX,
  unreadIntegers,
  type ValidationContext,
  validRange,
} from "@flow-editor/core";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const error = (code: Issue["code"], message: string, pointer: string, nodeId?: string): Issue => ({
  code,
  severity: "error",
  message,
  pointer,
  ...(nodeId === undefined ? {} : { nodeId }),
});

/** The largest file of one version that Desktop takes, in bytes. */
const MAX_BYTES = 4 << 20;
/** The most lists and objects inside each other that Desktop's JSON reader takes. */
const MAX_DEPTH = 127;

/** Half of a character: a surrogate without the other one. */
const HALF = /\p{Surrogate}/u;

/**
 * What JavaScript reads as JSON and Desktop's reader does not, with the places. `deep` says that
 * the value is nested so far that nothing else should go through it.
 */
export function jsonIssues(text: string, value: unknown): { issues: Issue[]; deep: boolean } {
  const issues: Issue[] = [];
  const say = (message: string, pointer?: string) =>
    issues.push({
      code: "parse",
      severity: "error",
      message,
      ...(pointer === undefined ? { offset: 0 } : { pointer }),
    });
  if (text.charCodeAt(0) === 0xfeff) {
    say(
      "the file starts with a byte order mark, which Desktop cannot read: save it without one, as the editor does with the next change",
    );
  }
  // No text has more bytes than three for each of its units.
  if (text.length * 3 > MAX_BYTES && new TextEncoder().encode(text).length > MAX_BYTES) {
    say("the file is over 4 MiB: Desktop does not take one that large");
  }
  const half = "has half of a character (a lone surrogate), which Desktop cannot read";
  const open: { value: unknown; at: string; depth: number }[] = [{ value, at: "", depth: 1 }];
  for (let next = open.pop(); next; next = open.pop()) {
    const { value: v, at, depth } = next;
    if (typeof v === "string" && HALF.test(v)) say(`this text ${half}`, at);
    else if (typeof v === "number" && !Number.isFinite(v)) {
      say("this number is too large for Desktop to read", at);
    } else if (typeof v === "object" && v !== null) {
      if (depth > MAX_DEPTH) {
        say(`this is nested more than ${MAX_DEPTH} deep, which Desktop cannot read`, "");
        return { issues, deep: true };
      }
      for (const [key, x] of Object.entries(v)) {
        if (HALF.test(key)) say(`a name here ${half}`, at);
        open.push({ value: x, at: joinPointer(at, key), depth: depth + 1 });
      }
    }
  }
  return { issues, deep: false };
}

/** Whole numbers written so that Desktop reads a decimal, or nothing: 2.0, 2e0, over 64 bits. */
export function numberIssues(doc: object, schema: object, catalog: ActionCatalog): Issue[] {
  const say = (written: string) =>
    /^-?\d+$/.test(written) && written !== "-0"
      ? `${written} is too large for Desktop to read`
      : `${written} is a decimal to Desktop: write the whole number plainly, as ${Number(written) || 0}`;
  const steps = listOf((doc as Json).stages).flatMap((raw, i) => {
    const s = obj(raw);
    const action = s?.kind === "action" ? actionOf(catalog, str(s.action)) : undefined;
    const params = obj(s?.params);
    if (!action || !params) return [];
    return unreadIntegers(action.inputs, params).map(({ pointer, written }) =>
      error(
        "bad-params",
        say(written),
        `${joinPointer("/stages", i, "params")}${pointer}`,
        str(s?.stage_id),
      ),
    );
  });
  const own = unreadIntegers(schema, doc).map((x) => error("schema", say(x.written), x.pointer));
  return [...own, ...steps];
}

const FLOW_ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

/** Why a flow cannot have an id, in plain words. `builtIn` is what Tamma's own workflows have. */
export function idProblem(id: string, builtIn: readonly string[]): string | undefined {
  if (builtIn.includes(id)) {
    return `"${id}" is the id of a workflow built into Tamma: give the flow another id`;
  }
  if (FLOW_ID.test(id)) return undefined;
  return id.includes(".")
    ? `"${id}" is not a flow id: lower-case words joined by dots, like "project.x"`
    : `the id "${id}" needs a dot, as in "project.x": Desktop loads no other flow`;
}

/** The flow's id is one Desktop loads. An id that is not text is the schema's to refuse. */
export function idIssues(doc: object, builtIn: readonly string[]): Issue[] {
  const { id } = doc as Json;
  const why = typeof id === "string" ? idProblem(id, builtIn) : undefined;
  if (why === undefined) return [];
  return [error(builtIn.includes(id as string) ? "built-in-id" : "schema", why, "/id")];
}

/** The fields of a definition that its graph counts as features, when the engine table has them. */
const FEATURE_FIELDS = ["on", "next", "role", "retry", "title", "params", "limits", "changelog"];
/** What can be told from a flow about a feature: whether the flow uses it. */
const canTell = (feature: string) =>
  /^(kind|action|trigger|param):./.test(feature) ||
  /^format:\d+$/.test(feature) ||
  FEATURE_FIELDS.some((f) => feature === `field:${f}`);

/** Why the engine a flow needs cannot be told here, when its table has features we cannot read. */
export function engineDoubt(catalog: ActionCatalog): string | undefined {
  const strange = Object.keys(catalog.engine?.features ?? {}).filter((f) => !canTell(f));
  if (!strange.length) return undefined;
  return `the Desktop folder lists engine features this editor does not know (${strange.sort().join(", ")}), so whether the flow says the engine it needs cannot be judged here: Desktop's own check of the flow decides`;
}

export function engineIssues(doc: object, catalog: ActionCatalog): Issue[] {
  const message = engineDoubt(catalog);
  if (message === undefined) return [];
  const pointer = obj((doc as Json).requires) ? "/requires/engine" : "";
  return [{ code: "contract", rule: "unknown-feature", severity: "warning", message, pointer }];
}

/** Every trigger is one that something fires. */
export function triggerIssues(doc: object, catalog: ActionCatalog): Issue[] {
  const fired = triggersOf(catalog);
  if (!fired) return [];
  const ids = fired.map((t) => t.id);
  return Object.keys(obj((doc as Json).triggers) ?? {})
    .filter((name) => !ids.includes(name))
    .map((name) =>
      error(
        "unknown-trigger",
        `nothing in Desktop fires the trigger ${name}, so it would never start the flow (it can be ${ids.join(", ") || "none"})`,
        joinPointer("/triggers", name),
      ),
    );
}

/** The flow a step starts through its `flow` parameter. A call step names its own. */
export function startedBy(step: Json): string | undefined {
  return step.kind === "call" ? undefined : str(obj(step.params)?.flow);
}

/** A range as Desktop writes one: `^major.minor` or `^major.minor.patch`, as its first version. */
const caret = (range: string) => {
  const m = /^\^(\d+\.\d+)(\.\d+)?$/.exec(range);
  return m ? parseVersion(`${m[1]}${m[2] ?? ".0"}`) : null;
};

/**
 * Whether a version is in a range. Desktop's caret stops at the next major and, below 1.0.0, at
 * the next minor; npm's stops at the next patch below 0.1.0. Other ranges are read as npm does.
 */
export function inRange(version: string, range: string): boolean {
  const [from, v] = [caret(range), parseVersion(version)];
  if (!from || !v) return satisfies(version, range);
  if (v.major !== from.major || (v.major === 0 && v.minor !== from.minor)) return false;
  return v.minor !== from.minor ? v.minor > from.minor : v.patch >= from.patch;
}

/**
 * `requires.flows` lists every flow a step starts and no other, each with a range that a version
 * of it is in.
 */
export function requiredFlowIssues(doc: object, known: ValidationContext["knownFlows"]): Issue[] {
  const issues: Issue[] = [];
  const declared = obj(obj((doc as Json).requires)?.flows) ?? {};
  const started = new Set<string>();
  listOf((doc as Json).stages).forEach((raw, i) => {
    const s = obj(raw);
    if (!s) return;
    if (s.kind === "call" && str(s.flow)) started.add(s.flow as string);
    const flow = startedBy(s);
    if (flow === undefined) return;
    started.add(flow);
    if (Object.hasOwn(declared, flow)) return;
    const id = str(s.stage_id);
    issues.push(
      error(
        "requires-flows",
        `step ${id ?? `#${i + 1}`} starts ${flow || "a flow with no name"}, which is not among the flows the flow requires: add it there with a range, such as "^1.0"`,
        joinPointer("/stages", i, "params", "flow"),
        id,
      ),
    );
  });
  for (const [flow, range] of Object.entries(declared)) {
    const at = joinPointer("/requires/flows", flow);
    if (!started.has(flow)) {
      issues.push(
        error(
          "requires-flows",
          `${flow} is among the flows the flow requires, but no step starts it`,
          at,
        ),
      );
    }
    // One of another shape is the schema's to refuse.
    if (typeof range !== "string" || !/^\^\d+\.\d+(\.\d+)?$/.test(range)) continue;
    if (!caret(range) || !validRange(range)) {
      const message = `the range ${range} of ${flow} has a number above ${U32_MAX}, which Desktop cannot read`;
      // Its shape is wrong to the loader, whatever versions there are.
      issues.push(error("schema", message, at));
      continue;
    }
    if (!known) continue;
    const versions = known.get(flow);
    if (!versions) {
      const message = `${flow} is among the flows the flow requires, and is not a known flow`;
      issues.push(error("unknown-flow", message, at));
    } else if (!versions.some((v) => parseVersion(v) && inRange(v, range))) {
      const message = `the flow requires ${flow} ${range}, but its versions are ${versions.join(", ")}`;
      issues.push(error("unsatisfied-range", message, at));
    }
  }
  return issues;
}

/**
 * What Desktop's version rules find in a change besides the shared ones: the steps run in list
 * order, so another order is major; a higher engine, or any change of the flows it starts, is minor.
 */
export function moreBumpFindings(
  before: { doc: object; graph: FlowGraph },
  after: { doc: object; graph: FlowGraph },
): BumpFinding[] {
  const out: BumpFinding[] = [];
  for (const id of diffGraphs(before.graph, after.graph).moved) {
    const reason = `step ${id} runs in another place among the steps`;
    out.push({ bump: "major", reason, at: `step:${id}/place` });
  }
  const engine = (g: FlowGraph) => parseEngineRequirement(g.requires?.engine ?? "") ?? 0;
  const [was, now] = [engine(before.graph), engine(after.graph)];
  if (was > 0 && now > was) {
    const reason = `it needs engine ${now}, and needed ${was}`;
    out.push({ bump: "minor", reason, at: "flow/requires/engine" });
  }
  const flows = (d: object) => new Map(Object.entries(obj(obj((d as Json).requires)?.flows) ?? {}));
  const [old, next] = [flows(before.doc), flows(after.doc)];
  for (const id of new Set([...old.keys(), ...next.keys()])) {
    if (old.get(id) === next.get(id)) continue;
    const reason = !old.has(id)
      ? `it now starts ${id}`
      : !next.has(id)
        ? `it no longer starts ${id}`
        : `it starts other versions of ${id}`;
    out.push({ bump: "minor", reason, at: `flow/requires/flows/${id}` });
  }
  return out;
}
