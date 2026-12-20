/**
 * Edits are pure: each returns a new pack and leaves the one it was given alone, so the editor can
 * keep every state for undo and redo and re-derive the graph after each edit. Each works on one
 * workflow of the pack, named by its id or its index; an id that two workflows or two stages
 * share names neither, and is refused. The new pack remembers the text of the one it was made
 * from, so writing it changes only what was edited.
 */
import { adoptSource, cloneTracked as clone } from "@flow-editor/core";
import type { WorkflowSelector } from "./graph.ts";
import {
  type LitePack,
  type LiteStage,
  type LiteTarget,
  type LiteWorkflow,
  obj,
  ROUTE_FIELDS,
  type RouteField,
  stagesOf,
  str,
  targetOf,
  workflowsOf,
} from "./types.ts";

/** Route fields a stage must have. */
const REQUIRED_ROUTES: readonly RouteField[] = ["on_pass", "on_fail"];

function workflowOf(doc: LitePack, wf: WorkflowSelector): LiteWorkflow {
  const found = workflowsOf(doc).filter((x) =>
    typeof wf === "number" ? x.index === wf : x.w.workflow_id === wf,
  );
  if (found.length > 1) {
    throw new Error(
      `${wf} is the id of ${found.length} workflows of the pack: give each its own in the JSON`,
    );
  }
  const w = found[0]?.w;
  if (!w) throw new Error(`no workflow ${wf} in pack ${doc.pack_id}`);
  if (!Array.isArray(w.stages)) w.stages = [];
  return w as unknown as LiteWorkflow;
}

const nameOf = (w: LiteWorkflow) => w.workflow_id;

function indexOf(w: LiteWorkflow, id: string): number {
  const found = stagesOf(w as unknown as Record<string, unknown>).filter(
    (x) => x.s.stage_id === id,
  );
  if (found.length > 1) {
    throw new Error(
      `${id} is the id of ${found.length} stages of workflow ${nameOf(w)}: give each its own in the JSON`,
    );
  }
  if (!found[0]) throw new Error(`no stage ${id} in workflow ${nameOf(w)}`);
  return found[0].index;
}

const hasStage = (w: LiteWorkflow, id: string) =>
  stagesOf(w as unknown as Record<string, unknown>).some((x) => x.s.stage_id === id);

/** What names an item of a list, so that a value given back whole keeps each item's text. */
const identify = (item: unknown): string | undefined => {
  const o = obj(item);
  return str(o?.stage_id) ?? str(o?.workflow_id) ?? str(o?.type);
};

/** Points every route at stage `from` somewhere else (`to`), or leaves it. */
function retarget(w: LiteWorkflow, from: string, to: (s: LiteStage) => LiteTarget): void {
  for (const { s: r } of stagesOf(w as unknown as Record<string, unknown>)) {
    for (const [field] of ROUTE_FIELDS) {
      const t = targetOf(r[field]);
      if (typeof t === "object" && t.goto === from) r[field] = clone(to(r as unknown as LiteStage));
    }
  }
}

/**
 * Adds `stage` to workflow `wf` after stage `after`, or first when `after` is null. What `after`
 * goes to on pass is now this stage, which goes on to where that went, unless it says otherwise.
 */
export function addStage(
  doc: LitePack,
  wf: WorkflowSelector,
  stage: LiteStage,
  after: string | null,
): LitePack {
  const next = clone(doc);
  const w = workflowOf(next, wf);
  if (hasStage(w, stage.stage_id)) {
    throw new Error(`stage id ${stage.stage_id} is already used in workflow ${nameOf(w)}`);
  }
  const at = after === null ? 0 : indexOf(w, after) + 1;
  const added = clone(stage);
  const before = w.stages[at - 1];
  w.stages.splice(at, 0, added);
  // One that repeats on pass has no way forward to come into.
  const to = targetOf(before?.on_pass);
  if (!before || to === undefined || to === "retry") return next;
  if (added.on_pass === "complete") added.on_pass = to;
  before.on_pass = { goto: added.stage_id };
  return next;
}

/**
 * Removes a stage; every route to it goes where it went on pass instead (or escalates, when it
 * went nowhere else on pass). The entry moves the same way, and a stage that went to no other
 * stage on pass cannot be removed while it is the entry.
 */
export function removeStage(doc: LitePack, wf: WorkflowSelector, id: string): LitePack {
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
export function moveStage(doc: LitePack, wf: WorkflowSelector, id: string, to: number): LitePack {
  const next = clone(doc);
  const w = workflowOf(next, wf);
  const [stage] = w.stages.splice(indexOf(w, id), 1) as [LiteStage];
  w.stages.splice(Math.max(0, Math.min(to, w.stages.length)), 0, stage);
  return next;
}

/** Renames a stage, every route to it, and the entry when it is the entry. */
export function renameStage(doc: LitePack, wf: WorkflowSelector, id: string, to: string): LitePack {
  if (id === to) return clone(doc);
  const next = clone(doc);
  const w = workflowOf(next, wf);
  if (hasStage(w, to)) {
    throw new Error(`stage id ${to} is already used in workflow ${nameOf(w)}`);
  }
  (w.stages[indexOf(w, id)] as LiteStage).stage_id = to;
  retarget(w, id, () => ({ goto: to }));
  if (w.entry === id) w.entry = to;
  return next;
}

/** Keys that would reach an object's prototype rather than one of its fields. */
const NOT_FIELDS = new Set(["__proto__", "constructor", "prototype"]);

const has = (holder: unknown, path: readonly string[]): boolean =>
  path.length === 0 ||
  (typeof holder === "object" &&
    holder !== null &&
    Object.hasOwn(holder, path[0] as string) &&
    has((holder as Record<string, unknown>)[path[0] as string], path.slice(1)));

function setPath(holder: Record<string, unknown>, path: string[], value: unknown): void {
  const [key, ...rest] = path;
  if (key === undefined) throw new Error("no field named");
  const bad = path.find((k) => NOT_FIELDS.has(k));
  if (bad !== undefined) throw new Error(`${bad} is not a field`);
  // Removing what is not there changes nothing: no empty holder is made for it.
  if (value === undefined && !has(holder, path)) return;
  const old = Object.hasOwn(holder, key) ? holder[key] : undefined;
  let next: unknown;
  if (rest.length) {
    next = old && typeof old === "object" ? old : {};
    setPath(next as Record<string, unknown>, rest, value);
  } else {
    next = clone(value);
    adoptSource(next, old, identify);
  }
  if (next === undefined) delete holder[key];
  else {
    // Defines the field itself, so no key can reach a setter of the prototype.
    Object.defineProperty(holder, key, {
      value: next,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
}

/** Sets (or, with undefined, removes) a field of a stage at `path`. */
export function setStageField(
  doc: LitePack,
  wf: WorkflowSelector,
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
  wf: WorkflowSelector,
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
  wf: WorkflowSelector,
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
  if (typeof target === "object" && !hasStage(w, target.goto)) {
    throw new Error(`no stage ${target.goto} in workflow ${nameOf(w)}`);
  }
  stage[field] = clone(target);
  return next;
}
