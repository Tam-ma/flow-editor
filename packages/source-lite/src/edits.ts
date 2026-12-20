/**
 * Edits are pure: each returns a new pack and leaves the one it was given alone, so the editor can
 * keep every state for undo and redo and re-derive the graph after each edit. Each works on one
 * workflow of the pack, named by its id.
 */
import { type ActionCatalog, END } from "@flow-editor/core";
import { liteInfo, pinnedCatalog } from "./contract.ts";
import {
  type LitePack,
  type LiteStage,
  type LiteTarget,
  type LiteWorkflow,
  ROUTE_FIELDS,
  type RouteField,
  targetOf,
} from "./types.ts";

const clone = <T>(v: T): T => structuredClone(v);

/** Route fields a stage must have. */
const REQUIRED_ROUTES: readonly RouteField[] = ["on_pass", "on_fail"];

function workflowOf(doc: LitePack, wf: string): LiteWorkflow {
  const w = doc.workflows.find((x) => x.workflow_id === wf);
  if (!w) throw new Error(`no workflow ${wf} in pack ${doc.pack_id}`);
  return w;
}

function indexOf(w: LiteWorkflow, id: string): number {
  const i = w.stages.findIndex((s) => s.stage_id === id);
  if (i < 0) throw new Error(`no stage ${id} in workflow ${w.workflow_id}`);
  return i;
}

/** Points every route at stage `from` somewhere else (`to`), or leaves it. */
function retarget(w: LiteWorkflow, from: string, to: (s: LiteStage) => LiteTarget): void {
  for (const s of w.stages) {
    const r = s as unknown as Record<string, unknown>;
    for (const [field] of ROUTE_FIELDS) {
      const t = targetOf(r[field]);
      if (typeof t === "object" && t.goto === from) r[field] = clone(to(s));
    }
  }
}

/** Adds `stage` to workflow `wf` after stage `after`, or first when `after` is null. */
export function addStage(
  doc: LitePack,
  wf: string,
  stage: LiteStage,
  after: string | null,
): LitePack {
  const next = clone(doc);
  const w = workflowOf(next, wf);
  if (w.stages.some((s) => s.stage_id === stage.stage_id)) {
    throw new Error(`stage id ${stage.stage_id} is already used in workflow ${wf}`);
  }
  w.stages.splice(after === null ? 0 : indexOf(w, after) + 1, 0, clone(stage));
  return next;
}

/**
 * Removes a stage; every route to it goes where it went on pass instead (or escalates, when it
 * went nowhere else on pass). The entry moves the same way, and a stage that went to no other
 * stage on pass cannot be removed while it is the entry.
 */
export function removeStage(doc: LitePack, wf: string, id: string): LitePack {
  const next = clone(doc);
  const w = workflowOf(next, wf);
  const [gone] = w.stages.splice(indexOf(w, id), 1) as [LiteStage];
  const onPass = targetOf(gone.on_pass);
  const successor: LiteTarget =
    onPass === undefined || onPass === "retry" || (typeof onPass === "object" && onPass.goto === id)
      ? "escalate"
      : onPass;
  if (w.entry === id) {
    if (typeof successor !== "object") {
      throw new Error(
        `stage ${id} is the entry and goes to no stage on pass: choose a new entry first`,
      );
    }
    w.entry = successor.goto;
  }
  retarget(w, id, () => successor);
  return next;
}

/** Moves a stage to position `to` in the workflow's list (the order is for reading only). */
export function moveStage(doc: LitePack, wf: string, id: string, to: number): LitePack {
  const next = clone(doc);
  const w = workflowOf(next, wf);
  const [stage] = w.stages.splice(indexOf(w, id), 1) as [LiteStage];
  w.stages.splice(Math.max(0, Math.min(to, w.stages.length)), 0, stage);
  return next;
}

/** Renames a stage, every route to it, and the entry when it is the entry. */
export function renameStage(doc: LitePack, wf: string, id: string, to: string): LitePack {
  if (id === to) return clone(doc);
  const next = clone(doc);
  const w = workflowOf(next, wf);
  if (w.stages.some((s) => s.stage_id === to)) {
    throw new Error(`stage id ${to} is already used in workflow ${wf}`);
  }
  (w.stages[indexOf(w, id)] as LiteStage).stage_id = to;
  retarget(w, id, () => ({ goto: to }));
  if (w.entry === id) w.entry = to;
  return next;
}

/** Keys that would reach an object's prototype rather than one of its fields. */
const NOT_FIELDS = new Set(["__proto__", "constructor", "prototype"]);

function setPath(holder: Record<string, unknown>, path: string[], value: unknown): void {
  if (path.length === 0) throw new Error("no field named");
  const bad = path.find((k) => NOT_FIELDS.has(k));
  if (bad !== undefined) throw new Error(`${bad} is not a field`);
  let at = holder;
  for (const key of path.slice(0, -1)) {
    const inner = Object.hasOwn(at, key) ? at[key] : undefined;
    if (!inner || typeof inner !== "object") at[key] = {};
    at = at[key] as Record<string, unknown>;
  }
  const last = path[path.length - 1] as string;
  if (value === undefined) delete at[last];
  else at[last] = clone(value);
}

/** Sets (or, with undefined, removes) a field of a stage at `path`. */
export function setStageField(
  doc: LitePack,
  wf: string,
  id: string,
  path: string[],
  value: unknown,
): LitePack {
  if (path.length === 0) throw new Error("no field named");
  const next = clone(doc);
  const w = workflowOf(next, wf);
  setPath(w.stages[indexOf(w, id)] as unknown as Record<string, unknown>, path, value);
  return next;
}

/** Sets (or, with undefined, removes) a field of the workflow at `path`. */
export function setWorkflowField(
  doc: LitePack,
  wf: string,
  path: string[],
  value: unknown,
): LitePack {
  if (path.length === 0) throw new Error("no field named");
  const next = clone(doc);
  setPath(workflowOf(next, wf) as unknown as Record<string, unknown>, path, value);
  return next;
}

/**
 * Routes a stage's `field` to a target: a stage (`{goto}`), or `complete`, `retry`, `escalate` or
 * `halt`. Null removes an optional route (the engine then uses its default).
 */
export function connectRoute(
  doc: LitePack,
  wf: string,
  from: string,
  field: RouteField,
  target: LiteTarget | null,
): LitePack {
  const next = clone(doc);
  const w = workflowOf(next, wf);
  const stage = w.stages[indexOf(w, from)] as unknown as Record<string, unknown>;
  if (target === null) {
    if (REQUIRED_ROUTES.includes(field))
      throw new Error(`${field} is required: route it somewhere`);
    delete stage[field];
    return next;
  }
  if (typeof target === "object" && !w.stages.some((s) => s.stage_id === target.goto)) {
    throw new Error(`no stage ${target.goto} in workflow ${wf}`);
  }
  stage[field] = clone(target);
  return next;
}

/** A place a route leaves a stage from: one per outcome its kind routes. */
export interface LiteRouteSlot {
  handle: string;
  kind: "on";
  label: string;
  field: RouteField;
}

/**
 * The edits for one workflow, in the shapes the editor uses for every source: steps are stages,
 * and a route slot is `on:<outcome>`.
 */
export function liteEdits(wf: string, catalog: ActionCatalog = pinnedCatalog) {
  const info = liteInfo(catalog);
  const slots = (doc: LitePack, id: string): LiteRouteSlot[] => {
    const w = workflowOf(doc, wf);
    const s = w.stages[indexOf(w, id)] as LiteStage;
    const kind = info.stageKinds.find((k) => k.id === s.kind);
    return (kind?.outcomes ?? [])
      .filter((o) => o.route !== undefined)
      .map((o) => ({
        handle: `on:${o.outcome}`,
        kind: "on" as const,
        label: o.outcome,
        field: o.route as RouteField,
      }));
  };
  return {
    stepIds: (doc: LitePack) => workflowOf(doc, wf).stages.map((s) => s.stage_id),
    step: (doc: LitePack, id: string) => workflowOf(doc, wf).stages.find((s) => s.stage_id === id),
    addStep: (doc: LitePack, stage: LiteStage, after: string | null) =>
      addStage(doc, wf, stage, after),
    removeStep: (doc: LitePack, id: string) => removeStage(doc, wf, id),
    moveStep: (doc: LitePack, id: string, to: number) => moveStage(doc, wf, id, to),
    renameStep: (doc: LitePack, id: string, to: string) => renameStage(doc, wf, id, to),
    setStepField: (doc: LitePack, id: string, path: string[], value: unknown) =>
      setStageField(doc, wf, id, path, value),
    setField: (doc: LitePack, path: string[], value: unknown) =>
      setWorkflowField(doc, wf, path, value),
    routeSlots: slots,
    /** Routes slot `handle` of stage `from` to stage `to`, or to {@link END} (complete). */
    connect(doc: LitePack, from: string, handle: string, to: string): LitePack {
      const slot = slots(doc, from).find((s) => s.handle === handle);
      if (!slot) {
        const kind = workflowOf(doc, wf).stages.find((s) => s.stage_id === from)?.kind;
        throw new Error(`a ${kind} stage has no route ${handle}`);
      }
      return connectRoute(doc, wf, from, slot.field, to === END ? "complete" : { goto: to });
    },
  };
}
