/**
 * Structured edits of a Brain flow. Each is pure: it returns a new flow, which remembers the text of
 * the one it was made from, so writing it changes only what was edited. The inspector sees a step in
 * short: `params` holds each input's value (or `{"$variable": id}`), `outputs` the variable each
 * output goes to, and `on` the step each outcome leads to.
 */
import {
  type ActionCatalog,
  adoptSource,
  cloneTracked as clone,
  END,
  type NodeKind,
  parseEngineRequirement,
  perDocument,
  type Requirement,
  type RouteSlot,
  requiredEngine,
  type SourceEditor,
  type StepField,
  writtenNumber,
} from "@flow-editor/core";
import { fits, PLAIN } from "./checks.ts";
import {
  type BrainActivityEntry,
  brainInfo,
  FINISH,
  FORK,
  JOIN,
  kindOf,
  plainType,
} from "./contract.ts";
import { DONE, portsOf, slotOf, toGraph } from "./graph.ts";
import {
  activitiesOf,
  type BrainActivity,
  type BrainConnection,
  type BrainFlow,
  declarationsOf,
  FLOW_ID,
  FLOW_VERSION,
  heldBy,
  type Link,
  linksOf,
  OWN_FIELDS,
  obj,
  POOLS,
  ROLLBACK_OF,
  STEP_ID,
  str,
  variablesOf,
} from "./types.ts";

const KIND_ORDER: readonly NodeKind[] = [
  "action",
  "branch",
  "parallel",
  "join",
  "call",
  "wait",
  "outcome",
];

/** The flow's own fields, as `flow` gives them and `setField` takes them. */
const FLOW_FIELDS: readonly StepField[] = [
  { path: ["title"], label: "Name", control: { type: "text" }, required: true },
  { path: ["description"], label: "Description", control: { type: "text", multiline: true } },
  {
    path: ["version"],
    label: "Version",
    control: { type: "text" },
    required: true,
    hint: "major.minor.patch",
  },
  {
    path: ["elsaVersion"],
    label: "Elsa version",
    control: { type: "integer", min: 1 },
    required: true,
    hint: "its place in the history: one more with each version",
  },
  {
    path: ["requires", "engine"],
    label: "Engine",
    control: { type: "text", placeholder: ">=1" },
    required: true,
    hint: "the lowest engine of a cell that can run it",
  },
  {
    path: ["requires", "flows"],
    label: "Sub-flows",
    control: { type: "json" },
    hint: "a range of versions for each flow it starts",
  },
  {
    path: ["customProperties", POOLS],
    label: "Pools",
    control: { type: "json" },
    required: true,
    hint: "the pools whose cells load it",
  },
  {
    path: ["variables"],
    label: "Variables",
    control: { type: "json" },
    required: true,
    hint: "what its steps pass on to each other",
  },
];

/** Engine features in words: activities, and the inputs of activities that are older than them. */
const usedIn = (features: readonly string[]) => {
  const named = features.map((f) => f.slice(f.indexOf(":") + 1));
  const whole = new Set(features.filter((f) => f.startsWith("action:")).map((f) => f.slice(7)));
  return named.filter((n) => whole.has(n) || !whole.has(n.slice(0, n.lastIndexOf("."))));
};

/** Keys that would reach an object's prototype rather than one of its fields. */
const NOT_FIELDS = new Set(["__proto__", "constructor", "prototype"]);

const nameItem = (item: unknown) => str(obj(item)?.id);

function put(holder: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined) delete holder[key];
  // Defines the field itself, so no key can reach a setter of the prototype.
  else {
    Object.defineProperty(holder, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
}

function setPath(holder: Record<string, unknown>, path: readonly string[], value: unknown): void {
  const [key, ...rest] = path;
  if (key === undefined) throw new Error("no field named");
  const wrong = path.find((k) => NOT_FIELDS.has(k));
  if (wrong !== undefined) throw new Error(`${wrong} is not a field`);
  const old = Object.hasOwn(holder, key) ? holder[key] : undefined;
  if (rest.length) {
    const next = old !== null && typeof old === "object" ? old : {};
    setPath(next as Record<string, unknown>, rest, value);
    put(holder, key, next);
  } else {
    const next = clone(value);
    adoptSource(next, old, nameItem);
    put(holder, key, next);
  }
}

/** Whether two JSON values are the same. */
function same(a: unknown, b: unknown): boolean {
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return Object.is(a, b);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && same(Reflect.get(a, k), Reflect.get(b, k)))
  );
}

function stepsOf(doc: BrainFlow): BrainActivity[] {
  const root = obj(doc.root);
  if (!root) throw new Error("the flow has no flowchart to hold steps: add its root in the JSON");
  if (!Array.isArray(root.activities)) root.activities = [];
  if (!Array.isArray(root.connections)) root.connections = [];
  return root.activities as BrainActivity[];
}

function indexOf(doc: BrainFlow, id: string): number {
  stepsOf(doc);
  const found = activitiesOf(doc).filter((s) => s.a.id === id);
  if (found.length > 1) {
    throw new Error(`${id} is the id of ${found.length} steps: give each its own in the JSON`);
  }
  if (!found[0]) throw new Error(`no step ${id}`);
  return found[0].index;
}

const stepOf = (doc: BrainFlow, id: string) => stepsOf(doc)[indexOf(doc, id)] as BrainActivity;

function checkNewId(doc: BrainFlow, id: string): void {
  if (!STEP_ID.test(id)) {
    throw new Error(`"${id}" is not a step id: use letters, digits and _, starting with a letter`);
  }
  if (obj(doc.root)?.id === id) throw new Error(`${id} is already the id of the flowchart`);
  if (activitiesOf(doc).some((s) => s.a.id === id)) {
    throw new Error(`${id} is already the id of a step`);
  }
}

const portOf = (c: BrainConnection) => c.source.port ?? DONE;

/** The connections that can be read, from or to a step. */
function connectionsWhere(
  doc: BrainFlow,
  keep: (c: BrainConnection) => boolean,
): BrainConnection[] {
  return linksOf(doc)
    .map((l) => doc.root.connections[l.index] as BrainConnection)
    .filter(keep);
}

function dropConnections(doc: BrainFlow, gone: readonly BrainConnection[]): void {
  if (!gone.length) return;
  const out = new Set<unknown>(gone);
  // In the list itself, so that it keeps its place in the text.
  const left = doc.root.connections.filter((c) => !out.has(c));
  doc.root.connections.splice(0, doc.root.connections.length, ...left);
}

function retarget(c: BrainConnection, to: string): void {
  if (c.target.activity === to) return;
  c.target.activity = to;
  // The bends were drawn for the way it went before.
  if (Array.isArray(c.vertices) && c.vertices.length) c.vertices = [];
}

/** The outcome a step goes on by when nothing special happened: Done, or the only one it has. */
const plainPort = (ports: readonly string[] | null): string | undefined =>
  ports?.includes(DONE) ? DONE : ports?.length === 1 ? ports[0] : undefined;

const newConnection = (from: string, port: string, to: string): BrainConnection => ({
  source: { activity: from, ...(port === DONE ? {} : { port }) },
  target: { activity: to },
  vertices: [],
});

/** Leads an outcome of a step to exactly these steps, changing only the connections that differ. */
function route(doc: BrainFlow, from: string, port: string, targets: readonly string[]): void {
  const old = connectionsWhere(doc, (c) => c.source.activity === from && portOf(c) === port);
  const wanted = new Set(targets);
  const spare: BrainConnection[] = [];
  for (const c of old) if (!wanted.delete(c.target.activity)) spare.push(c);
  for (const to of wanted) {
    const c = spare.shift();
    if (c) retarget(c, to);
    else doc.root.connections.push(newConnection(from, port, to));
  }
  dropConnections(doc, spare);
}

/** The steps of a flow by id, what leaves each, and its variables. */
const indexOfFlow = perDocument((doc: BrainFlow) => {
  const steps = new Map<string, Record<string, unknown>>();
  for (const { a } of activitiesOf(doc)) {
    const id = str(a.id);
    if (id !== undefined && !steps.has(id)) steps.set(id, a);
  }
  const links = new Map<string, Link[]>();
  for (const l of linksOf(doc)) {
    const there = links.get(l.from);
    if (there) there.push(l);
    else links.set(l.from, [l]);
  }
  return { steps, links, declared: declarationsOf(doc) };
});

/** The value of an input as the inspector shows it. */
function shown(input: unknown): unknown {
  const held = heldBy(input);
  if (held.kind === "literal") return held.value ?? null;
  if (held.kind === "variable") return { $variable: held.id ?? "" };
  return held.kind === "other" ? { $expression: held.expression } : undefined;
}

/** A reference to a declared variable, as Studio writes one: with a copy of its declaration. */
function variableExpression(doc: BrainFlow, id: string): Record<string, unknown> {
  const v = variablesOf(doc).get(id);
  if (!v) throw new Error(`the flow declares no variable ${id}`);
  const { isArray, ...rest } = v;
  return { type: "Variable", value: clone(isArray === true ? v : rest) };
}

function expressionOf(doc: BrainFlow, value: unknown): unknown {
  const o = obj(value);
  if (o && Object.keys(o).length === 1) {
    if (typeof o.$variable === "string") return variableExpression(doc, o.$variable);
    if (obj(o.$expression)) return o.$expression;
  }
  return { type: "Literal", value };
}

/** The editor for Brain flows; `catalog` gives the activities, and what each takes and ends with. */
export function brainEditor(catalog: ActionCatalog): SourceEditor<BrainFlow> {
  const info = brainInfo(catalog);
  const entries = [...info.activities.values()];
  const stepKinds = KIND_ORDER.filter((k) => entries.some((e) => kindOf(e) === k));
  const entryOf = (s: BrainActivity) => info.activities.get(s.type);

  function setInput(doc: BrainFlow, s: BrainActivity, name: string, value: unknown): void {
    const spec = entryOf(s)?.inputs.find((i) => i.name === name);
    const old = Object.hasOwn(s, name) ? obj(s[name]) : undefined;
    if (NOT_FIELDS.has(name) || OWN_FIELDS.has(name) || (!spec && !old?.expression)) {
      throw new Error(`${s.type} has no input ${name}`);
    }
    if (value === undefined) {
      put(s, name, undefined);
      return;
    }
    const bound = catalog.actions
      .find((x) => x.id === s.type)
      ?.floors.find((f) => f.param === name);
    // The cell reads no bound written 30.0, so setting 30 there is an edit.
    const unread = () =>
      bound !== undefined &&
      typeof value === "number" &&
      !PLAIN.test(writtenNumber(obj(old?.expression) ?? {}, "value") ?? "");
    if (old?.expression && same(shown(old), value) && !unread()) return;
    if (bound && obj(value)) {
      throw new Error(
        `${name} must be written out, from ${bound.min} to ${bound.max}: the cell takes no variable for it`,
      );
    }
    const expression = obj(old?.expression);
    const next = expressionOf(doc, value) as Record<string, unknown>;
    if (old && expression && unread()) {
      // An object of its own, so the spelling goes too: an equal number keeps the one it had.
      put(old, "expression", { ...expression, ...next });
    } else if (expression && !obj(value)?.$expression) {
      // Whatever else the input and its expression hold stays.
      if (expression.type !== next.type) setPath(s, [name, "expression", "type"], next.type);
      setPath(s, [name, "expression", "value"], next.value);
    } else if (expression) {
      setPath(s, [name, "expression"], next);
    } else {
      setPath(s, [name], {
        typeName: str(old?.typeName) ?? (spec ? plainType(spec.type) : "Object"),
        expression: next,
      });
    }
  }

  function setOutput(doc: BrainFlow, s: BrainActivity, name: string, value: unknown): void {
    const spec = entryOf(s)?.outputs.find((o) => o.name === name);
    const old = Object.hasOwn(s, name) ? obj(s[name]) : undefined;
    if (NOT_FIELDS.has(name) || OWN_FIELDS.has(name) || (!spec && !old?.memoryReference)) {
      throw new Error(`${s.type} has no output ${name}`);
    }
    if (value === undefined || value === null || value === "") {
      put(s, name, undefined);
      return;
    }
    if (typeof value !== "string" || !variablesOf(doc).has(value)) {
      throw new Error(`the flow declares no variable ${String(value)}`);
    }
    if (old?.memoryReference) setPath(s, [name, "memoryReference", "id"], value);
    else {
      setPath(s, [name], {
        typeName: spec ? plainType(spec.type) : "Object",
        memoryReference: { id: value },
      });
    }
  }

  /** Where a route may lead: a step, or for the end of the flow the step that finishes it. */
  function targetOf(doc: BrainFlow, to: unknown): string {
    if (typeof to !== "string" || !to) throw new Error("name the step the outcome leads to");
    if (to !== END) {
      indexOf(doc, to);
      return to;
    }
    const finish = activitiesOf(doc).find((s) => s.a.type === FINISH);
    if (!finish) throw new Error(`a Brain flow ends at a Finish step: add one, and lead there`);
    return str(finish.a.id) ?? "";
  }

  function checkPort(doc: BrainFlow, s: BrainActivity, port: string): void {
    const ports = portsOf(s, info);
    const there = connectionsWhere(doc, (c) => c.source.activity === s.id && portOf(c) === port);
    if (ports === null || ports.includes(port) || there.length) return;
    throw new Error(
      ports.length
        ? `step ${s.id} (${s.type}) never ends with ${port}: it can end with ${ports.join(", ")}`
        : `step ${s.id} (${s.type}) ends the flow: ${port} leads nowhere`,
    );
  }

  function setRoute(doc: BrainFlow, s: BrainActivity, port: string, value: unknown): void {
    if (value === undefined || value === null) {
      route(doc, s.id, port, []);
      return;
    }
    checkPort(doc, s, port);
    const targets = (Array.isArray(value) ? value : [value]).map((to) => targetOf(doc, to));
    route(doc, s.id, port, targets);
  }

  function routesOf(
    doc: BrainFlow,
    id: string,
    from = connectionsWhere(doc, (x) => x.source.activity === id),
  ): Record<string, string | string[]> {
    const all = new Map<string, string[]>();
    for (const c of from) {
      const l = all.get(portOf(c)) ?? [];
      if (!l.includes(c.target.activity)) l.push(c.target.activity);
      all.set(portOf(c), l);
    }
    return Object.fromEntries([...all].map(([port, to]) => [port, to.length === 1 ? to[0]! : to]));
  }

  function view(
    doc: BrainFlow,
    s: BrainActivity,
    routes = routesOf(doc, s.id),
  ): Record<string, unknown> {
    const params: Record<string, unknown> = {};
    const outputs: Record<string, unknown> = {};
    for (const [name, v] of Object.entries(s)) {
      if (OWN_FIELDS.has(name)) continue;
      const held = obj(v);
      if (held?.expression) params[name] = shown(held);
      else if (held?.memoryReference) outputs[name] = obj(held.memoryReference)?.id;
    }
    return {
      id: s.id,
      ...(s.name !== undefined ? { name: s.name } : {}),
      action: s.type,
      params,
      outputs,
      on: routes,
      ...(s.metadata !== undefined ? { metadata: s.metadata } : {}),
    };
  }

  /** Sets each member of a group to what `value` holds, and takes away those it leaves out. */
  function setEach(
    now: unknown,
    value: unknown,
    what: string,
    set: (k: string, v: unknown) => void,
  ) {
    const next = obj(value);
    if (value !== undefined && !next) throw new Error(`${what} are an object`);
    for (const k of Object.keys(obj(now) ?? {}))
      if (!next || !Object.hasOwn(next, k)) set(k, undefined);
    for (const [k, v] of Object.entries(next ?? {})) set(k, v);
  }

  function setStepField(doc: BrainFlow, id: string, path: string[], value: unknown): BrainFlow {
    const [field, name, ...more] = path;
    if (field === undefined) throw new Error("no field named");
    if (field === "id") throw new Error("rename the step to change its id");
    const next = clone(doc);
    const s = stepOf(next, id);
    const now = view(next, s);
    if (field === "action" || (field === "type" && name === undefined)) {
      const entry = info.activities.get(String(value));
      if (!entry) throw new Error(`${String(value)} is not in the list of Brain activities`);
      s.type = entry.type;
      if (s.version !== entry.version) s.version = entry.version;
      return next;
    }
    const groups: Record<string, (k: string, v: unknown) => void> = {
      params: (k, v) => setInput(next, s, k, v),
      outputs: (k, v) => setOutput(next, s, k, v),
      on: (k, v) => setRoute(next, s, k, v),
    };
    const set = Object.hasOwn(groups, field) ? groups[field] : undefined;
    if (!set) setPath(s, path, value);
    else if (name === undefined) setEach(now[field], value, field, set);
    else if (more.length === 0) set(name, value);
    else {
      // A place inside an input's value.
      const holder = { value: clone(obj(now[field])?.[name] ?? {}) };
      setPath(holder, ["value", ...more], value);
      set(name, holder.value);
    }
    return next;
  }

  function requirements(doc: BrainFlow, cat: ActionCatalog): Requirement[] {
    const graph = toGraph(doc, cat);
    const need = requiredEngine(graph, cat);
    const least = need?.version ?? cat.engine?.baseline;
    const written = graph.requires?.engine;
    const declared = written === undefined ? null : parseEngineRequirement(written, cat.engine);
    return [
      {
        path: ["requires", "engine"],
        label: "Engine",
        ...(written === undefined ? {} : { declared: written }),
        ...(least === undefined ? {} : { minimum: `>=${least}` }),
        met: declared !== null && (least === undefined || declared >= least),
        why:
          need && least !== cat.engine?.baseline
            ? `it uses ${usedIn(need.because).join(", ")}`
            : "the first engine has all it uses",
      },
    ];
  }

  function routeSlots(doc: BrainFlow, id: string, cat: ActionCatalog): RouteSlot[] {
    const { steps, links } = indexOfFlow(doc);
    const s = steps.get(id);
    if (!s) return [];
    const ports = portsOf(s, brainInfo(cat));
    const used = links.get(id) ?? [];
    const slots = new Map<string, RouteSlot>();
    // A connection from an outcome the step does not have still shows, so it can be moved.
    for (const port of [...(ports ?? []), ...used.map((l) => l.port)]) {
      const slot = slotOf(ports, port);
      const handle = slot.kind === "on" ? `on:${slot.label}` : "next";
      if (!slots.has(handle)) {
        slots.set(handle, {
          handle,
          kind: slot.kind,
          label: slot.kind === "on" ? slot.label : "next",
        });
      }
    }
    return [...slots.values()];
  }

  function connect(doc: BrainFlow, from: string, handle: string, to: string): BrainFlow {
    const next = clone(doc);
    const s = stepOf(next, from);
    if (handle !== "next" && !handle.startsWith("on:")) {
      throw new Error(`a Brain step has no route "${handle}"`);
    }
    const port = handle === "next" ? DONE : handle.slice(3);
    checkPort(next, s, port);
    const now = routesOf(next, from)[port];
    if (Array.isArray(now)) {
      throw new Error(
        `${port} of step ${from} leads to several steps side by side: change them in the step's routes`,
      );
    }
    route(next, from, port, [targetOf(next, to)]);
    return next;
  }

  /** An activity to start a step of a kind from, with the inputs it cannot do without. */
  function newStep(kind: NodeKind, id: string, cat: ActionCatalog, runs?: string): BrainActivity {
    const { activities } = brainInfo(cat);
    const entry =
      runs === undefined
        ? [...activities.values()].find((e) => kindOf(e) === kind)
        : activities.get(runs);
    if (!entry) {
      throw new Error(
        runs === undefined
          ? `the list of Brain activities has none for a ${kind} step`
          : `${runs} is not in the list of Brain activities`,
      );
    }
    const literal = (name: string, value: unknown) => {
      const input = entry.inputs.find((i) => i.name === name);
      return input
        ? { [name]: { typeName: plainType(input.type), expression: { type: "Literal", value } } }
        : {};
    };
    return {
      ...(entry.type === FORK ? literal("branches", ["first", "second"]) : {}),
      // Waits for the branches that run, whichever outcome each had.
      ...(entry.type === JOIN ? literal("mode", "WaitAllActive") : {}),
      id,
      name: titleOf(entry),
      type: entry.type,
      version: entry.version,
      customProperties: {},
      metadata: {},
    };
  }

  return {
    stepKinds,
    newStep,
    addStep(doc, step, after) {
      const next = clone(doc);
      const { id, ...rest } = clone(step) as BrainActivity;
      checkNewId(next, id);
      const steps = stepsOf(next);
      const chart = str(next.root.nodeId);
      const made: Record<string, unknown> = {};
      const own = Object.entries(rest).filter(([k]) => k !== "nodeId");
      for (const [k, v] of own) if (!OWN_FIELDS.has(k)) put(made, k, v);
      made.id = id;
      if (chart !== undefined) made.nodeId = `${chart}:${id}`;
      for (const [k, v] of own) if (OWN_FIELDS.has(k)) put(made, k, v);
      const name = str(made.name);
      const names = new Set(steps.map((s) => str(s.name)));
      for (let i = 2; name && names.has(str(made.name)); i++) made.name = `${name} ${i}`;
      const added = made as BrainActivity;
      steps.splice(after === null ? 0 : indexOf(next, after) + 1, 0, added);
      const out = after === null ? undefined : plainPort(portsOf(stepOf(next, after), info));
      if (after === null || out === undefined) return next;
      const led = connectionsWhere(
        next,
        (c) => c.source.activity === after && portOf(c) === out,
      ).map((c) => c.target.activity);
      const ports = portsOf(added, info);
      // With several ways on, the first its catalog names: one at least, so nothing is cut off.
      const on = plainPort(ports) ?? ports?.[0];
      if (led.length && on === undefined) return next;
      route(next, after, out, [id]);
      if (on !== undefined) route(next, id, on, led);
      return next;
    },
    removeStep(doc, id) {
      const next = clone(doc);
      const at = indexOf(next, id);
      const out = connectionsWhere(next, (c) => c.source.activity === id);
      const into = connectionsWhere(
        next,
        (c) => c.target.activity === id && c.source.activity !== id,
      );
      const after = [...new Set(out.map((c) => c.target.activity))].filter((x) => x !== id);
      stepsOf(next).splice(at, 1);
      const gone = [...out];
      for (const c of into) {
        const to = after[0];
        const twin =
          to !== undefined &&
          connectionsWhere(next, () => true).some(
            (o) =>
              o !== c &&
              o.source.activity === c.source.activity &&
              portOf(o) === portOf(c) &&
              o.target.activity === to,
          );
        // One way on: what led to the step now leads there, unless it is there already.
        if (after.length === 1 && to !== c.source.activity && !twin) retarget(c, to as string);
        else gone.push(c);
      }
      dropConnections(next, gone);
      return next;
    },
    moveStep(doc, id, to) {
      const next = clone(doc);
      const steps = stepsOf(next);
      const [step] = steps.splice(indexOf(next, id), 1) as [BrainActivity];
      steps.splice(Math.max(0, Math.min(to, steps.length)), 0, step);
      return next;
    },
    renameStep(doc, id, to) {
      const next = clone(doc);
      if (id === to) return next;
      const s = stepOf(next, id);
      checkNewId(next, to);
      s.id = to;
      if (s.nodeId?.endsWith(`:${id}`)) s.nodeId = `${s.nodeId.slice(0, -id.length)}${to}`;
      for (const c of connectionsWhere(next, () => true)) {
        if (c.source.activity === id) c.source.activity = to;
        if (c.target.activity === id) c.target.activity = to;
      }
      return next;
    },
    setStepField,
    connect,
    flow: (doc) =>
      obj(doc) && {
        ...doc,
        title: doc.name,
        version: obj(doc.customProperties)?.[FLOW_VERSION],
        elsaVersion: doc.version,
      },
    flowFields: FLOW_FIELDS,
    requirements,
    variablesFor(doc, id, name) {
      const { steps, declared } = indexOfFlow(doc);
      const s = steps.get(id);
      const input = info.activities.get(str(s?.type) ?? "")?.inputs.find((i) => i.name === name);
      if (!input || input.safety_bounds) return [];
      return [...declared].flatMap(([v, all]) =>
        all.every((d) => fits(d, input.type)) ? [{ id: v, name: str(all[0]?.v.name) ?? v }] : [],
      );
    },
    writtenInput(doc, id, name) {
      const expression = obj(obj(indexOfFlow(doc).steps.get(id)?.[name])?.expression);
      return expression?.type === "Literal" ? writtenNumber(expression, "value") : undefined;
    },
    variableName(doc, id) {
      const v = indexOfFlow(doc).declared.get(id)?.[0]?.v;
      return v && (str(v.name) ?? id);
    },
    outcomes(doc, id) {
      const { steps, links } = indexOfFlow(doc);
      const s = steps.get(id);
      if (!s) return [];
      const used = (links.get(id) ?? []).map((l) => l.port ?? DONE);
      return [...new Set([...(portsOf(s, info) ?? []), ...used])];
    },
    setField(doc, path, value) {
      const [field, inner] = path;
      if (field === undefined) throw new Error("no field named");
      if (
        field === "root" &&
        (inner === undefined || ["activities", "connections", "id"].includes(inner))
      ) {
        throw new Error("edit steps and their connections with the step edits");
      }
      const alias: Record<string, string[]> = {
        version: ["customProperties", FLOW_VERSION],
        elsaVersion: ["version"],
        title: ["name"],
      };
      const next = clone(doc);
      const at = Object.hasOwn(alias, field) ? alias[field] : undefined;
      setPath(next, at ? [...at, ...path.slice(1)] : path, value);
      return next;
    },
    duplicate(doc, id) {
      if (id.length > 64 || !FLOW_ID.test(id)) {
        throw new Error(
          `"${id}" is not a flow id: use lower-case words joined by dashes, at most 64 characters`,
        );
      }
      const next = clone(doc);
      next.definitionId = id;
      next.version = 1;
      next.customProperties = obj(next.customProperties) ?? {};
      next.customProperties[FLOW_VERSION] = "1.0.0";
      delete next.customProperties[ROLLBACK_OF];
      return next;
    },
    stepIds: (doc) => activitiesOf(doc).flatMap((s) => str(s.a.id) ?? []),
    step(doc, id) {
      const { steps, links } = indexOfFlow(doc);
      const s = steps.get(id);
      const from = (links.get(id) ?? []).map((l) => doc.root.connections[l.index]!);
      return s && view(doc, s as BrainActivity, routesOf(doc, id, from));
    },
    stepFields(kind): StepField[] {
      return [
        { path: ["name"], label: "Name", control: { type: "text" } },
        { path: ["action"], label: "Action", control: { type: "action" }, required: true },
        {
          path: ["params"],
          label: "Inputs",
          control: { type: "params" },
          hint: `a value, or {"$variable": "<variable id>"}`,
        },
        ...(kind === "outcome"
          ? []
          : [
              {
                path: ["outputs"],
                label: "Outputs",
                control: { type: "json" as const },
                hint: "the variable each output goes to",
              },
              {
                path: ["on"],
                label: "Outcomes",
                control: { type: "routes" as const, unset: "(nowhere)", end: false as const },
              },
            ]),
      ];
    },
    routeSlots,
  };
}

const titleOf = (e: BrainActivityEntry) => e.display_name ?? e.type;
