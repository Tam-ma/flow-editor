import { adoptSource, cloneTracked as clone, writePlainly } from "@flow-editor/core";
import { conditions, renameInExpression } from "./expressions.ts";
import type { DesktopDoc, Stage } from "./index.ts";
import { END_TARGET, needsFormat2 } from "./index.ts";

/**
 * Edits are pure: each returns a new document and leaves the one it was given alone, so the
 * editor can keep every state for undo and redo and re-derive the graph after each edit. The new
 * document remembers the text of the one it was made from, so writing it changes only what was
 * edited.
 */

/** Fields that name another step (or "end"). */
const SINGLE = ["next", "else", "join", "body", "on_timeout", "approved", "rejected"] as const;

function rewriteTargets(stage: Stage, map: (target: string) => string | null): void {
  const s = stage as Record<string, unknown>;
  for (const f of SINGLE) {
    if (typeof s[f] === "string") {
      const t = map(s[f] as string);
      if (t === null) delete s[f];
      else s[f] = t;
    }
  }
  if (s.on && typeof s.on === "object") {
    const on = s.on as Record<string, unknown>;
    for (const [k, v] of Object.entries(on)) {
      if (typeof v !== "string") continue;
      const t = map(v);
      if (t === null) delete on[k];
      else on[k] = t;
    }
  }
  if (Array.isArray(s.cases)) {
    for (const c of s.cases as Record<string, unknown>[]) {
      if (typeof c?.goto === "string") c.goto = map(c.goto) ?? "end";
    }
  }
  if (Array.isArray(s.branches)) {
    s.branches = (s.branches as unknown[])
      .map((b) => (typeof b === "string" ? map(b) : b))
      .filter((b) => b !== null && b !== "end");
  }
}

function index(doc: DesktopDoc, id: string): number {
  const i = doc.stages.findIndex((s) => s.stage_id === id);
  if (i < 0) throw new Error(`no step ${id}`);
  return i;
}

/** Turns a format-1 document into format 2 (`"format": 2` first). */
export function toFormat2(doc: DesktopDoc): DesktopDoc {
  if (doc.format === 2) return clone(doc);
  const { format: _f, ...rest } = clone(doc);
  const next: DesktopDoc = { format: 2, ...rest };
  adoptSource(next, doc);
  return next;
}

/** What names an item of a list, so that a value given back whole keeps each item's text. */
const identify = (item: unknown): unknown => {
  const o = item && typeof item === "object" ? (item as Record<string, unknown>) : undefined;
  return o?.stage_id ?? o?.when;
};

/** Sets (or, with undefined, removes) a field, keeping the text of what stays the same in it. */
export function setKey(holder: Record<string, unknown>, key: string, value: unknown): void {
  if (value === undefined) {
    delete holder[key];
    return;
  }
  const next = clone(value);
  adoptSource(next, holder[key], identify);
  holder[key] = next;
  // Desktop reads 2.0 as a decimal, so the person who sets 2 over it means another number.
  if (typeof next === "number") writePlainly(holder, key);
}

/**
 * Desktop's schema takes a step called `end`, and so does the check of a file that has one. No edit
 * makes one, though: as a route, `end` is the end of the flow, so no route could reach that step.
 */
function refuseReserved(id: string): void {
  if (id === END_TARGET)
    throw new Error(`step id ${END_TARGET} is reserved for the end of the flow`);
}

/** Kinds that go on to the next step in the list when they name no `next`. */
const FALLS_THROUGH = new Set(["action", "call", "join", "loop", "wait"]);

/** Where a new step that names no plain `next` leads on: a gate by its yes, a branch by each way. */
function leadOn(stage: Stage, to: string): void {
  const s = stage as unknown as Record<string, unknown>;
  const on = (t: unknown) => (t === END_TARGET ? to : t);
  if (s.kind === "gate") s.approved = on(s.approved);
  if (s.kind !== "branch") return;
  s.else = on(s.else);
  for (const c of (s.cases as { goto: unknown }[] | undefined) ?? []) c.goto = on(c.goto);
}

/**
 * Adds `stage` after step `after`, or first when `after` is null. It comes into the way `after`
 * goes on by: its `next`, or the step that follows in the list.
 */
export function addStep(doc: DesktopDoc, stage: Stage, after: string | null): DesktopDoc {
  refuseReserved(stage.stage_id);
  if (doc.stages.some((s) => s.stage_id === stage.stage_id)) {
    throw new Error(`step id ${stage.stage_id} is already used`);
  }
  let next = needsFormat2(stage) ? toFormat2(doc) : clone(doc);
  const at = after === null ? 0 : index(next, after) + 1;
  const added = clone(stage) as Stage & { next?: string };
  const before = next.stages[at - 1] as (Stage & { next?: string }) | undefined;
  const following = next.stages[at]?.stage_id ?? END_TARGET;
  next.stages.splice(at, 0, added);
  if (!before || !FALLS_THROUGH.has(before.kind)) return next;
  const to = before.next ?? following;
  const falls = FALLS_THROUGH.has(added.kind);
  // The list alone already leads to the new step.
  if (before.next !== undefined) {
    if (!falls && added.kind !== "gate" && added.kind !== "branch" && to !== END_TARGET)
      return next;
    before.next = added.stage_id;
    if (falls && added.next === undefined && to !== following) {
      added.next = to;
      if (next.format !== 2) next = toFormat2(next);
    }
  }
  leadOn(added, to);
  return next;
}

/**
 * Removes a step; every route to it goes where it would have gone instead. A step that fell
 * through to it in list order keeps going to that same place, with an explicit `next` when the
 * list order would now send it elsewhere. Without `canRoute`, where no step may have a `next`, it
 * takes the list order.
 */
export function removeStep(doc: DesktopDoc, id: string, canRoute = true): DesktopDoc {
  let next = clone(doc);
  const i = index(next, id);
  const gone = next.stages[i] as Stage;
  const following = next.stages[i + 1]?.stage_id ?? END_TARGET;
  const successor =
    gone.kind === "outcome" || gone.kind === "gate" || gone.kind === "branch"
      ? END_TARGET
      : typeof gone.next === "string"
        ? gone.next
        : following;
  const before = next.stages[i - 1] as Record<string, unknown> | undefined;
  const fellThrough =
    before !== undefined && FALLS_THROUGH.has(String(before.kind)) && before.next === undefined;
  next.stages.splice(i, 1);
  for (const s of next.stages) rewriteTargets(s, (t) => (t === id ? successor : t));
  if (canRoute && fellThrough && before && successor !== following) {
    before.next = successor;
    if (next.format !== 2) next = toFormat2(next);
  }
  return next;
}

/** Moves a step to position `to` in the list. */
export function moveStep(doc: DesktopDoc, id: string, to: number): DesktopDoc {
  const next = clone(doc);
  const [stage] = next.stages.splice(index(next, id), 1);
  next.stages.splice(Math.max(0, Math.min(to, next.stages.length)), 0, stage as Stage);
  return next;
}

/** Renames a step and every route that names it. */
export function renameStep(doc: DesktopDoc, id: string, to: string): DesktopDoc {
  refuseReserved(to);
  if (id === to) return clone(doc);
  if (doc.stages.some((s) => s.stage_id === to)) throw new Error(`step id ${to} is already used`);
  const next = clone(doc);
  (next.stages[index(next, id)] as Stage).stage_id = to;
  for (const s of next.stages) {
    rewriteTargets(s, (t) => (t === id ? to : t));
    for (const c of conditions(s)) setAt(s, c.at, renameInExpression(c.text, id, to));
  }
  return next;
}

/** Keys that would reach an object's prototype instead of a field of the definition. */
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Refuses a field path through an object's prototype. */
export function checkPath(path: readonly string[]): void {
  for (const key of path) {
    if (UNSAFE_KEYS.has(key)) throw new Error(`"${key}" is not a field of a definition`);
  }
}

/** Sets (or, with undefined, removes) a field of a step at `path`. */
export function setStepField(
  doc: DesktopDoc,
  id: string,
  path: string[],
  value: unknown,
): DesktopDoc {
  if (path.length === 0) throw new Error("no field named");
  checkPath(path);
  let next = clone(doc);
  const stage = next.stages[index(next, id)] as Record<string, unknown>;
  let holder = stage;
  for (const key of path.slice(0, -1)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") {
      throw new Error(`"${key}" is not a field of a definition`);
    }
    if (!holder[key] || typeof holder[key] !== "object") holder[key] = {};
    holder = holder[key] as Record<string, unknown>;
  }
  const last = path[path.length - 1] as string;
  if (last === "__proto__" || last === "constructor" || last === "prototype") {
    throw new Error(`"${last}" is not a field of a definition`);
  }
  setKey(holder, last, value);
  if (next.format !== 2 && needsFormat2(stage as Stage)) next = toFormat2(next);
  return next;
}

/** Sets the value at a JSON pointer inside `root` (the pointer must exist). */
function setAt(root: Record<string, unknown>, pointer: string, value: unknown): void {
  const segs = pointer.split("/").slice(1);
  let holder: Record<string, unknown> | unknown[] = root;
  for (const seg of segs.slice(0, -1)) {
    holder = (holder as Record<string, unknown>)[seg] as Record<string, unknown>;
  }
  (holder as Record<string, unknown>)[segs[segs.length - 1] as string] = value;
}
