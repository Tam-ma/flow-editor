import {
  type ActionCatalog,
  cloneTracked as clone,
  defaultParams,
  END,
  type NodeKind,
  type RouteSlot,
  type SourceEditor,
  type StepField,
} from "@flow-editor/core";
import { NO_FORMAT_2 } from "./contract.ts";
import {
  addStep,
  checkPath,
  moveStep,
  removeStep,
  renameStep,
  setKey,
  setStepField,
  toFormat2,
} from "./edits.ts";
import { type DesktopDoc, type Stage, V2_FIELDS } from "./index.ts";

const KINDS: readonly NodeKind[] = [
  "action",
  "branch",
  "parallel",
  "join",
  "call",
  "loop",
  "wait",
  "gate",
  "outcome",
];

const OFF = `Off: ${NO_FORMAT_2}.`;

/** Flow-level fields only format 2 has. */
const V2_FLOW_FIELDS = new Set(["params", "limits", "changelog"]);
const ID_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

function findStage(doc: DesktopDoc, id: string): Stage | undefined {
  return Array.isArray(doc.stages) ? doc.stages.find((s) => s?.stage_id === id) : undefined;
}

function newStep(kind: NodeKind, id: string, catalog: ActionCatalog): Stage {
  const base = { kind, stage_id: id };
  switch (kind) {
    case "action": {
      const action = catalog.actions[0];
      return action
        ? { ...base, action: action.id, params: defaultParams(action) }
        : { ...base, action: "", params: {} };
    }
    case "branch":
      return { ...base, cases: [{ when: "true", goto: "end" }], else: "end" };
    case "parallel":
      return { ...base, branches: [], join: "" };
    case "join":
      return { ...base, mode: "all" };
    case "call":
      return { ...base, flow: "", range: "^1", params: {} };
    case "loop":
      return { ...base, body: "", max_iterations: 3 };
    case "wait":
      return { ...base, timeout_ms: 1000 };
    case "gate":
      return { ...base, question: "Continue?", approved: "end", rejected: "end" };
    case "outcome":
      return { ...base, outcome: "done" };
  }
}

const title: StepField = {
  path: ["title"],
  label: "Title",
  control: { type: "text", placeholder: "shown in the graph" },
};
const next: StepField = {
  path: ["next"],
  label: "Next",
  control: { type: "target", end: true },
  hint: "empty: the step that follows in the list",
};
const retry: StepField = { path: ["retry"], label: "Retry", control: { type: "retry" } };
const routes: StepField = {
  path: ["on"],
  label: "Outcome routes",
  control: { type: "routes" },
  hint: "where each outcome goes; unrouted outcomes take Next",
};
const role: StepField = { path: ["role"], label: "Role", control: { type: "role" } };
const target = (path: string, label: string, end = true, required = false): StepField => ({
  path: [path],
  label,
  control: { type: "target", end },
  ...(required ? { required } : {}),
});

function stepFields(kind: NodeKind): StepField[] {
  switch (kind) {
    case "action":
      return [
        title,
        { path: ["action"], label: "Action", control: { type: "action" }, required: true },
        { path: ["params"], label: "Parameters", control: { type: "params" }, required: true },
        role,
        retry,
        routes,
        next,
      ];
    case "branch":
      return [
        title,
        { path: ["cases"], label: "Cases", control: { type: "cases" }, required: true },
        target("else", "Else", true, true),
      ];
    case "parallel":
      return [
        title,
        { path: ["branches"], label: "Branches", control: { type: "targets" }, required: true },
        target("join", "Join", false, true),
      ];
    case "join":
      return [
        title,
        { path: ["mode"], label: "Wait for", control: { type: "enum", options: ["all", "any"] } },
        next,
      ];
    case "call":
      return [
        title,
        { path: ["flow"], label: "Flow", control: { type: "flow" }, required: true },
        {
          path: ["range"],
          label: "Version range",
          control: { type: "text", placeholder: "^1.2" },
          required: true,
        },
        { path: ["params"], label: "Parameters", control: { type: "json" } },
        retry,
        routes,
        next,
      ];
    case "loop":
      return [
        title,
        target("body", "Body", false, true),
        {
          path: ["max_iterations"],
          label: "Max iterations",
          control: { type: "integer", min: 1 },
          required: true,
        },
        { path: ["until"], label: "Until", control: { type: "condition" } },
        next,
      ];
    case "wait":
      return [
        title,
        { path: ["event"], label: "Event", control: { type: "text" } },
        { path: ["duration_ms"], label: "Duration (ms)", control: { type: "integer", min: 0 } },
        {
          path: ["timeout_ms"],
          label: "Timeout (ms)",
          control: { type: "integer", min: 1 },
          required: true,
        },
        target("on_timeout", "On timeout"),
        next,
      ];
    case "gate":
      return [
        title,
        {
          path: ["question"],
          label: "Question",
          control: { type: "text", multiline: true },
          required: true,
        },
        role,
        target("approved", "Approved", true, true),
        target("rejected", "Rejected", true, true),
      ];
    case "outcome":
      return [
        title,
        { path: ["outcome"], label: "Outcome", control: { type: "text" }, required: true },
      ];
    default:
      return [title];
  }
}

const slot = (handle: string, kind: RouteSlot["kind"], label = handle): RouteSlot => ({
  handle,
  kind,
  label,
});

function routeSlots(doc: DesktopDoc, id: string, catalog: ActionCatalog): RouteSlot[] {
  const s = findStage(doc, id);
  if (!s) return [];
  const onKeys = Object.keys(obj(s.on) ?? {});
  const outcomeSlots = (outcomes: string[]) => {
    const all = [...outcomes, ...onKeys.filter((k) => !outcomes.includes(k))];
    return all.map((o) => slot(`on:${o}`, "on", o));
  };
  switch (s.kind) {
    case "action": {
      const action = catalog.actions.find((a) => a.id === s.action);
      return [slot("next", "next"), ...outcomeSlots(action?.outcomes ?? [])];
    }
    case "call":
      return [slot("next", "next"), ...outcomeSlots([])];
    case "branch": {
      const cases = Array.isArray(s.cases) ? s.cases : [];
      return [
        ...cases.map((c, i) => slot(`case:${i}`, "case", String(obj(c)?.when ?? `case ${i + 1}`))),
        slot("case:new", "case", "+ case"),
        slot("else", "else"),
      ];
    }
    case "parallel":
      return [slot("fork", "fork", "branch")];
    case "loop":
      return [slot("body", "body"), slot("next", "next")];
    case "wait":
      return [slot("next", "next"), slot("timeout", "timeout", "on timeout")];
    case "gate":
      return [slot("approved", "approved"), slot("rejected", "rejected")];
    case "outcome":
      return [];
    default:
      return [slot("next", "next")];
  }
}

/** Which kinds of step have a route at each handle, and the field it sets. */
function connect(doc: DesktopDoc, from: string, handle: string, to: string): DesktopDoc {
  const s = findStage(doc, from);
  if (!s) throw new Error(`no step ${from}`);
  if (to !== END && !findStage(doc, to)) throw new Error(`no step ${to}`);
  const t = to === END ? "end" : to;
  const refuse = (): never => {
    throw new Error(`a ${s.kind} step has no route "${handle}"`);
  };
  const noEnd = (what: string) => {
    if (t === "end") throw new Error(`a ${what} cannot end the flow: pick a step`);
  };
  const [head, rest] = handle.includes(":")
    ? [handle.slice(0, handle.indexOf(":")), handle.slice(handle.indexOf(":") + 1)]
    : [handle, ""];
  switch (head) {
    case "next":
      if (!["action", "call", "join", "loop", "wait"].includes(s.kind)) refuse();
      return setStepField(doc, from, ["next"], t);
    case "on":
      if (!["action", "call"].includes(s.kind) || !rest) refuse();
      return setStepField(doc, from, ["on", rest], t);
    case "case": {
      if (s.kind !== "branch") refuse();
      const cases = clone(Array.isArray(s.cases) ? (s.cases as Record<string, unknown>[]) : []);
      if (rest === "new") cases.push({ when: "true", goto: t });
      else {
        const i = Number(rest);
        const c = cases[i];
        if (!Number.isInteger(i) || !c) refuse();
        (c as Record<string, unknown>).goto = t;
      }
      return setStepField(doc, from, ["cases"], cases);
    }
    case "else":
      if (s.kind !== "branch") refuse();
      return setStepField(doc, from, ["else"], t);
    case "fork": {
      if (s.kind !== "parallel") refuse();
      noEnd("parallel branch");
      const branches = Array.isArray(s.branches) ? [...(s.branches as string[])] : [];
      if (!branches.includes(t)) branches.push(t);
      return setStepField(doc, from, ["branches"], branches);
    }
    case "body":
      if (s.kind !== "loop") refuse();
      noEnd("loop body");
      return setStepField(doc, from, ["body"], t);
    case "timeout":
      if (s.kind !== "wait") refuse();
      return setStepField(doc, from, ["on_timeout"], t);
    case "approved":
    case "rejected":
      if (s.kind !== "gate") refuse();
      return setStepField(doc, from, [head], t);
    default:
      return refuse();
  }
}

function setField(doc: DesktopDoc, path: string[], value: unknown): DesktopDoc {
  const [first] = path;
  if (first === undefined) throw new Error("no field named");
  checkPath(path);
  if (first === "stages") throw new Error("edit steps with the step edits");
  if (first === "format") throw new Error("the format follows from the features the flow uses");
  let next = V2_FLOW_FIELDS.has(first) && value !== undefined ? toFormat2(doc) : clone(doc);
  let holder = next as unknown as Record<string, unknown>;
  for (const key of path.slice(0, -1)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new Error(`"${key}" is not a field of a definition`);
    }
    if (!obj(holder[key])) holder[key] = {};
    holder = holder[key] as Record<string, unknown>;
  }
  const last = path[path.length - 1] as string;
  if (last === "__proto__" || last === "constructor" || last === "prototype") {
    throw new Error(`"${last}" is not a field of a definition`);
  }
  setKey(holder, last, value);
  // A format-2 field emptied by the edit goes away with its last entry.
  if (path.length > 1 && V2_FLOW_FIELDS.has(first)) {
    const top = (next as unknown as Record<string, unknown>)[first];
    if (obj(top) && Object.keys(top as object).length === 0 && value === undefined) {
      next = clone(next);
      delete (next as unknown as Record<string, unknown>)[first];
    }
  }
  return next;
}

function duplicate(doc: DesktopDoc, id: string): DesktopDoc {
  if (!ID_PATTERN.test(id)) {
    throw new Error(`"${id}" is not a flow id: lower-case words joined by dots, like project.x`);
  }
  const next = clone(doc);
  next.id = id;
  next.version = "1.0.0";
  delete next.changelog;
  return next;
}

export const desktopEditor: SourceEditor<DesktopDoc> = {
  stepKinds: KINDS,
  newStep,
  addStep: (doc, step, after) => addStep(doc, step as Stage, after),
  removeStep,
  moveStep,
  renameStep,
  setStepField,
  connect,
  setField,
  duplicate,
  stepIds: (doc) => (Array.isArray(doc.stages) ? doc.stages.map((s) => String(s?.stage_id)) : []),
  step: (doc, id) => findStage(doc, id) as Record<string, unknown> | undefined,
  stepFields,
  routeSlots,
};

/** Refuses an edit that would make a flow format 2. */
const held = (before: DesktopDoc, after: DesktopDoc): DesktopDoc => {
  if (after.format === 2 && before.format !== 2) {
    throw new Error(`this cannot be used: ${NO_FORMAT_2}`);
  }
  return after;
};

const isV2 = (field: string | undefined) => (V2_FIELDS as readonly unknown[]).includes(field);

/** The edits for a checkout that does not offer format 2: what needs it is off, and says why. */
export const format1Editor: SourceEditor<DesktopDoc> = {
  ...desktopEditor,
  stepKinds: ["action"],
  addStep: (doc, step, after) => held(doc, desktopEditor.addStep(doc, step, after)),
  removeStep: (doc, id) => held(doc, removeStep(doc, id)),
  setStepField: (doc, id, path, value) => held(doc, setStepField(doc, id, path, value)),
  connect: (doc, from, handle, to) => held(doc, connect(doc, from, handle, to)),
  setField: (doc, path, value) => held(doc, setField(doc, path, value)),
  stepFields: (kind) => stepFields(kind).map((f) => (isV2(f.path[0]) ? { ...f, off: OFF } : f)),
  fieldOff: ([first]) => (first !== undefined && V2_FLOW_FIELDS.has(first) ? OFF : undefined),
};
