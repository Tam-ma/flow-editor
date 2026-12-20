import {
  type ActionCatalog,
  END,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  joinPointer,
} from "@flow-editor/core";
import { type LiteActionCatalog, liteInfo } from "./contract.ts";
import { list, obj, ROUTE_FIELDS, stageId, stagesOf, str, targetOf, workflowsOf } from "./types.ts";

/** A flow's id in the editor: one workflow of a pack. */
export const flowId = (packId: string, workflowId: string) => `${packId}/${workflowId}`;

export function parseFlowId(id: string): { pack: string; workflow: string } | null {
  const at = id.indexOf("/");
  if (at <= 0 || at === id.length - 1) return null;
  return { pack: id.slice(0, at), workflow: id.slice(at + 1) };
}

/** The workflow ids of a pack, in file order. */
export function workflowIds(doc: unknown): string[] {
  return workflowsOf(doc).map(({ w, index }) => str(w.workflow_id) ?? `#${index + 1}`);
}

/** Which workflow of a pack: its id, or its index in `workflows`. */
export type WorkflowSelector = string | number;

/** The workflow a selector names, with its index; undefined when the pack has none such. */
export function selectWorkflow(
  doc: unknown,
  which: WorkflowSelector,
): { w: Record<string, unknown>; index: number } | undefined {
  const all = workflowsOf(doc);
  return typeof which === "number"
    ? all.find((x) => x.index === which)
    : all.find((x) => x.w.workflow_id === which);
}

/** `{{ name }}` placeholders of a template, as the compiler reads them (null: unbalanced). */
export function templateVars(template: string): { vars: string[]; error?: string } {
  const vars: string[] = [];
  let rest = template;
  for (let start = rest.indexOf("{{"); start >= 0; start = rest.indexOf("{{")) {
    if (rest.slice(0, start).includes("}}")) return { vars, error: "unbalanced '}}' in template" };
    const after = rest.slice(start + 2);
    const end = after.indexOf("}}");
    if (end < 0) return { vars, error: "unclosed '{{' in template" };
    vars.push(after.slice(0, end).trim());
    rest = after.slice(end + 2);
  }
  if (rest.includes("}}")) return { vars, error: "unbalanced '}}' in template" };
  return { vars };
}

/**
 * Every field used by `value`, an instance of the pack schema's definition `def`, as the engine
 * table names them (`field:<definition>.<name>`; a call's are `field:ExactCall.<type>.<name>`).
 * Following the schema, as tamma-brain does, finds a field this editor has never heard of.
 */
function schemaFields(
  value: unknown,
  node: Record<string, unknown> | undefined,
  def: string,
  definitions: Record<string, unknown>,
  at: string,
  add: (feature: string, pointer: string) => void,
): void {
  if (!node) return;
  const ref = str(node.$ref);
  if (ref?.startsWith("#/definitions/")) {
    const name = ref.slice("#/definitions/".length);
    schemaFields(
      value,
      obj(Object.hasOwn(definitions, name) ? definitions[name] : undefined),
      name,
      definitions,
      at,
      add,
    );
    return;
  }
  // schemars wraps a described or optional reference.
  for (const n of [...list(node.allOf), ...list(node.anyOf)]) {
    schemaFields(value, obj(n), def, definitions, at, add);
  }
  // A tagged enum: follow the variant `type` names.
  for (const n of list(node.oneOf)) {
    const tag = list(obj(obj(obj(n)?.properties)?.type)?.enum)[0];
    if (typeof tag === "string" && tag === obj(value)?.type) {
      schemaFields(value, obj(n), `${def}.${tag}`, definitions, at, add);
    }
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      schemaFields(v, obj(node.items), def, definitions, joinPointer(at, i), add);
    });
    return;
  }
  const properties = obj(node.properties) ?? {};
  for (const [k, v] of Object.entries(obj(value) ?? {})) {
    if (v === undefined) continue;
    const p = joinPointer(at, k);
    if (!Object.hasOwn(properties, k)) {
      schemaFields(v, obj(node.additionalProperties), def, definitions, p, add);
      continue;
    }
    // `type` is the tag of a call, counted as `call:<type>`.
    if (!(def.startsWith("ExactCall.") && k === "type")) add(`field:${def}.${k}`, p);
    schemaFields(v, obj(properties[k]), def, definitions, p, add);
  }
}

/**
 * The engine-table features workflow `w` uses, each with where it is first used (`at` is the
 * workflow's own pointer): its fields, and each stage's kind, routes, calls, delivery actions and
 * template variables. These decide the engine its `requires` must name.
 */
export function workflowFeatures(w: unknown, catalog: ActionCatalog, at = ""): Map<string, string> {
  const out = new Map<string, string>();
  const add = (feature: string, pointer: string) => {
    if (!out.has(feature)) out.set(feature, pointer);
  };
  const definitions = obj(obj(liteInfo(catalog).contract.schema)?.definitions) ?? {};
  schemaFields(w, { $ref: "#/definitions/WorkflowDef" }, "", definitions, at, add);
  for (const { s, index } of stagesOf(obj(w) ?? {})) {
    const S = joinPointer(at, "stages", index);
    const kind = str(s.kind);
    if (kind) add(`stage_kind:${kind}`, joinPointer(S, "kind"));
    for (const [field] of ROUTE_FIELDS) {
      const t = targetOf(s[field]);
      if (t) add(`target:${typeof t === "string" ? t : "goto"}`, joinPointer(S, field));
    }
    for (const v of templateVars(str(s.template) ?? "").vars) {
      add(`template_var:${v}`, joinPointer(S, "template"));
    }
    list(s.exact_calls).forEach((raw, k) => {
      const c = obj(raw);
      const C = joinPointer(S, "exact_calls", k);
      if (str(c?.type)) add(`call:${str(c?.type)}`, C);
      const key = str(c?.action_key);
      if (kind === "deliver" && key) add(`delivery_action:${key}`, C);
    });
  }
  return out;
}

/**
 * Every engine-table feature that running workflow `index` takes: {@link workflowFeatures}, the
 * pack's own fields, and the calls the compiler writes for a stage that names none.
 */
export function featuresOf(
  doc: unknown,
  index: number,
  catalog: ActionCatalog,
): Map<string, string> {
  const pack = obj(doc) ?? {};
  const w = obj(list(pack.workflows)[index]);
  const out = new Map<string, string>();
  const add = (feature: string, pointer: string) => {
    if (!out.has(feature)) out.set(feature, pointer);
  };
  const schema = obj(liteInfo(catalog).contract.schema);
  schemaFields(
    { ...pack, workflows: [] },
    schema,
    "PackDocument",
    obj(schema?.definitions) ?? {},
    "",
    add,
  );
  if (!w) return out;
  const W = joinPointer("/workflows", index);
  for (const [f, p] of workflowFeatures(w, catalog, W)) add(f, p);
  for (const { s, index: i } of stagesOf(w)) {
    if (Array.isArray(s.exact_calls) || s.kind === "fanout") continue;
    add("call:provider_turn", joinPointer(W, "stages", i));
    if (s.kind === "verify") add("call:verify_gate", joinPointer(W, "stages", i));
  }
  return out;
}

/** The outcomes a stage kind lists, or null for a kind the catalog does not know. */
function kindOutcomes(catalog: ActionCatalog, kind: string | undefined): Set<string> | null {
  const k = liteInfo(catalog).stageKinds.find((x) => x.id === kind);
  return k ? new Set(k.outcomes.map((o) => o.outcome)) : null;
}

/**
 * Whether the core should hold a route to its stage kind's outcomes: `on_pass` and `on_fail`
 * always route, and the compiler refuses `on_depth_limit` off a fan-out and `on_denied` off a
 * deliver stage. It accepts `on_revise` and `on_exhausted` on any kind; where the kind never
 * produces them, the Lite checks warn instead.
 */
export function heldToKind(field: string): boolean {
  return field !== "on_revise" && field !== "on_exhausted";
}

/** One workflow of a pack as a flow graph. */
export function toGraph(doc: unknown, which: WorkflowSelector, catalog: ActionCatalog): FlowGraph {
  const pack = obj(doc) ?? {};
  const packId = str(pack.pack_id) ?? "";
  const found = selectWorkflow(doc, which);
  const w = found?.w ?? {};
  const W = joinPointer("/workflows", found?.index ?? list(pack.workflows).length);
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const calls: FlowGraph["calls"] = [];
  // A goto names a stage by the id it was given. One that names none must not land on the
  // graph's own names: the end of the flow, or the stand-in of a stage without an id.
  const given = new Set(stagesOf(w).map(({ s }) => str(s.stage_id)));
  const own = new Set([END, ...stagesOf(w).map(({ s, index }) => stageId(s, index))]);
  const goto = (id: string) => (!given.has(id) && own.has(id) ? `"${id}"` : id);
  for (const { s, index } of stagesOf(w)) {
    const id = stageId(s, index);
    const kind = str(s.kind);
    const n: FlowNode = { id, kind: "action", pointer: joinPointer(W, "stages", index) };
    if (kind !== undefined) n.action = kind;
    if (str(s.title)) n.title = str(s.title);
    if (str(s.role)) n.role = str(s.role);
    if (typeof s.max_retries === "number") n.retry = { max: s.max_retries };
    const outcomes = kindOutcomes(catalog, kind);
    const routed: string[] = [];
    for (const [field, outcome] of ROUTE_FIELDS) {
      const t = targetOf(s[field]);
      if (!t) continue;
      if (!outcomes || outcomes.has(outcome) || heldToKind(field)) routed.push(outcome);
      const edge: FlowEdge =
        typeof t === "object"
          ? { from: id, to: goto(t.goto), kind: "on", label: outcome, target: "goto" }
          : t === "retry"
            ? { from: id, to: id, kind: "on", label: outcome, target: "retry" }
            : { from: id, to: END, kind: "on", label: outcome, target: t };
      edges.push(edge);
    }
    if (routed.length) n.routedOutcomes = routed;
    for (const raw of list(s.spawn)) {
      const sp = obj(raw);
      const child = str(sp?.workflow_id);
      if (!child) continue;
      const range = str(sp?.version);
      calls.push({ flow: flowId(packId, child), ...(range ? { range } : {}), nodeId: id });
    }
    nodes.push(n);
  }
  const limits = Object.fromEntries(
    Object.entries(obj(w.limits) ?? {}).filter((e): e is [string, number] => {
      return typeof e[1] === "number";
    }),
  );
  const entry = str(w.entry);
  const requires = obj(w.requires);
  const workflowId = str(w.workflow_id) ?? (typeof which === "string" ? which : `#${which + 1}`);
  return {
    source: "lite",
    id: flowId(packId, workflowId),
    version: str(w.version) ?? "",
    title: str(w.title) ?? "",
    entry: entry !== undefined && nodes.some((n) => n.id === entry) ? entry : null,
    nodes,
    edges,
    limits,
    limitsPointer: joinPointer(W, "limits"),
    cyclesAllowed: true,
    params: {},
    triggers: [],
    expectedOutcomes: [],
    calls,
    stepsPointer: joinPointer(W, "stages"),
    features: found ? [...featuresOf(doc, found.index, catalog).keys()].sort() : [],
    requires: {
      ...(str(requires?.engine) ? { engine: str(requires?.engine) } : {}),
      pointer: joinPointer(W, "requires", "engine"),
    },
  };
}

export type { LiteActionCatalog };
