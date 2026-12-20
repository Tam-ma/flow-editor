import type { ValueControl } from "./fields.ts";
import { floorOn } from "./floors.ts";
import { joinPointer, pointerSegments } from "./locate.ts";
import type {
  ActionCatalog,
  CatalogAction,
  EdgeKind,
  Floor,
  FlowEdge,
  FlowGraph,
  Issue,
  NodeKind,
} from "./model.ts";
import { checkSchema, inputFields } from "./schema.ts";

/**
 * A place a route leaves a step from: the graph view draws one handle per slot, and dragging
 * from it to another step sets the field the slot stands for. Handles are `next`, `on:<outcome>`,
 * `case:<index>`, `case:new`, `else`, `fork`, `body`, `timeout`, `approved` and `rejected`.
 */
export interface RouteSlot {
  handle: string;
  kind: EdgeKind;
  label: string;
}

/** How the inspector edits one field of a step. */
export type FieldControl =
  | { type: "text"; multiline?: boolean; placeholder?: string }
  /** An expression on one line, shown whole. */
  | { type: "condition" }
  | { type: "integer"; min?: number }
  | { type: "enum"; options: string[] }
  /** One step id, or the end of the flow when `end` is set. */
  | { type: "target"; end: boolean }
  /** A list of step ids. */
  | { type: "targets" }
  /** Conditions in order, each with the step it goes to. */
  | { type: "cases" }
  /**
   * Outcome routes: outcome -> step, or the list of steps it leads to side by side. `unset` says
   * where an outcome without a route leads, when that is not the following step; `end: false` is
   * for a source whose flows end at a step of their own.
   */
  | { type: "routes"; unset?: string; end?: false }
  | { type: "retry" }
  /** A catalog action id. */
  | { type: "action" }
  /** What a step gives the flow it calls, typed by what that flow declares. */
  | { type: "callParams" }
  /** The step's parameters, typed by its action's inputs. */
  | { type: "params" }
  | { type: "role" }
  | { type: "boolean" }
  /** A flow id (sub-flow calls). */
  | { type: "flow" }
  /** A value shown by what it is: see {@link ValueControl}. */
  | { type: "value"; of: ValueControl };

export interface StepField {
  /** Path inside the step, as `setStepField` takes it. */
  path: string[];
  label: string;
  control: FieldControl;
  required?: boolean;
  hint?: string;
  /** Why the field cannot be used here: it is shown, and takes no change. */
  off?: string;
  /**
   * Each member of a group is written by itself, at its own path: a change of one does not write
   * the others again (a step's outputs, of which one may be in a form no field can show).
   */
  apart?: boolean;
}

/** A value a flow declares about what it needs to run, next to the lowest one it may have. */
export interface Requirement {
  /** The field, as `setField` takes it. */
  path: string[];
  label: string;
  /** As written, such as `">=3"`; undefined when the flow does not say. */
  declared?: string;
  /** The lowest value it may have, written the same way; undefined when it is not known. */
  minimum?: string;
  /** Whether what is declared is enough. */
  met: boolean;
  /** Why the minimum is what it is. */
  why: string;
}

/**
 * The optional editing capability of a source. Every edit is pure: it returns a new document
 * and leaves the one it was given alone, so the editor keeps each state for undo and redo.
 * Edits throw an `Error` with a message for the owner when they cannot be made.
 */
export interface SourceEditor<Doc> {
  /** The kinds of step this source can hold, in palette order. */
  stepKinds: readonly NodeKind[];
  /**
   * A new step of a kind, filled with values that make sense to start from. It runs the catalog's
   * action `action`, or one to start from when none is given.
   */
  newStep(kind: NodeKind, id: string, catalog: ActionCatalog, action?: string): unknown;
  /**
   * Adds `step` after step `after`, or first when `after` is null. It comes into the plain way
   * forward of `after`: that leads to it, and it leads to where that led. The other ways of `after`
   * stay. A step with no way on takes no way from another that leads somewhere.
   */
  addStep(doc: Doc, step: unknown, after: string | null): Doc;
  removeStep(doc: Doc, id: string): Doc;
  /** Moves a step to position `to` in the step list. */
  moveStep(doc: Doc, id: string, to: number): Doc;
  /** Renames a step and every route that names it. */
  renameStep(doc: Doc, id: string, to: string): Doc;
  /** Sets a field of a step at `path` (undefined removes it). */
  setStepField(doc: Doc, id: string, path: string[], value: unknown): Doc;
  /** Routes slot `handle` of step `from` to step `to` (or {@link END}). */
  connect(doc: Doc, from: string, handle: string, to: string): Doc;
  /** Sets a flow-level field at `path` (undefined removes it). */
  setField(doc: Doc, path: string[], value: unknown): Doc;
  /**
   * What the flow has to declare to run, worked out from the features it uses, for sources that
   * declare more than `requires.engine`.
   */
  requirements?(doc: Doc, catalog: ActionCatalog): Requirement[];
  /** The flow's own object, for a source whose document holds more than the flow (a Lite pack). */
  flow?(doc: Doc): Record<string, unknown> | undefined;
  /** Where the flow's own object is in the document, as a JSON pointer, with `flow`. */
  flowPointer?(doc: Doc): string | undefined;
  /**
   * The inspector fields of the flow itself, for a source whose flow is not shaped like Desktop's.
   * `setField` takes their paths, and `limits` with its floors has its own place in the inspector.
   * `flows` are the ids of the flows there are, for a field that names some.
   */
  flowFields?(doc: Doc, flows?: readonly string[]): readonly StepField[];
  /** Why a field of the flow itself cannot be used here, by its path: it takes no change. */
  fieldOff?(path: readonly string[]): string | undefined;
  /** Why a document is only to be read in the form and the graph: its JSON text can be edited. */
  locked?(doc: Doc): string | undefined;
  /** A copy of the flow under a new id, with its version reset. */
  duplicate(doc: Doc, id: string): Doc;
  /** The step ids, in list order. */
  stepIds(doc: Doc): string[];
  /** The step as stored, for the inspector. */
  step(doc: Doc, id: string): Record<string, unknown> | undefined;
  /**
   * The inspector fields of a kind of step, after its id and kind; with `at`, those of that step,
   * which can have fewer, or know more of what they take.
   */
  stepFields(kind: NodeKind, at?: { doc: Doc; id: string }): StepField[];
  /**
   * The variables that input `name` of step `id` can be taken from, for a source whose steps pass
   * values on by variable. The step then has `{ "$variable": id }` as the input's value.
   */
  variablesFor?(doc: Doc, id: string, name: string): { id: string; name: string }[];
  /** What a variable the flow declares is called; undefined when it declares none of that id. */
  variableName?(doc: Doc, id: string): string | undefined;
  /**
   * A number that input `name` of step `id` holds, as the file writes it, such as `30.0`; for a
   * source that keeps its inputs somewhere else than in the step's `params`.
   */
  writtenInput?(doc: Doc, id: string, name: string): string | undefined;
  /** The outcomes step `id` can have, for a source where the catalog alone does not tell. */
  outcomes?(doc: Doc, id: string): string[];
  /** Where routes can leave a step from. */
  routeSlots(doc: Doc, id: string, catalog: ActionCatalog): RouteSlot[];
}

/** The slot each edge leaves from: branch cases are numbered in order. */
export function edgeHandles(edges: readonly FlowEdge[]): string[] {
  const cases = new Map<string, number>();
  return edges.map((e) => {
    switch (e.kind) {
      case "on":
        return `on:${e.label ?? ""}`;
      case "case": {
        const i = cases.get(e.from) ?? 0;
        cases.set(e.from, i + 1);
        return `case:${i}`;
      }
      default:
        return e.kind;
    }
  });
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** A value a JSON Schema takes, to start a form from. */
export function defaultValue(schema: unknown, floor?: Floor): unknown {
  const s = obj(schema) ?? {};
  if ("default" in s) return structuredClone(s.default);
  if ("const" in s) return structuredClone(s.const);
  if (Array.isArray(s.enum)) return s.enum[0] ?? null;
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  switch (type) {
    case "integer":
    case "number": {
      if (floor?.max !== undefined) return floor.max;
      // The number nearest to 0 that is in bounds.
      const bound = (v: unknown, none: number) => (typeof v === "number" ? v : none);
      const least = Math.max(bound(s.minimum, -Infinity), bound(floor?.min, -Infinity));
      return Math.max(least, Math.min(0, bound(s.maximum, 0)));
    }
    case "boolean":
      return false;
    case "string":
      return "";
    case "array": {
      const least = typeof s.minItems === "number" ? Math.min(s.minItems, 100) : 0;
      return Array.from({ length: least }, () => defaultValue(s.items));
    }
    case "object":
      return {};
    default:
      return null;
  }
}

export function floorOf(action: CatalogAction, param: string): Floor | undefined {
  return floorOn(action.floors, param);
}

/**
 * Parameters for a new step running `action`: each required input gets a value that its schema
 * takes. One that nothing there gives a value for is left out, so the form shows it as not set.
 */
export function defaultParams(action: CatalogAction): Record<string, unknown> {
  const { properties, required } = inputFields(action.inputs);
  const out: Record<string, unknown> = {};
  for (const name of required) {
    const value = defaultValue(properties[name], floorOf(action, name));
    const at = joinPointer("", name);
    const refused = checkSchema(action.inputs, { [name]: value }).some(
      ({ pointer }) => pointer === at || pointer?.startsWith(`${at}/`),
    );
    if (!refused) out[name] = value;
  }
  return out;
}

/** The step an issue is about: the one it names, or the one its pointer is inside. */
export function issueNodeId(issue: Issue, g: FlowGraph | null): string | undefined {
  if (issue.nodeId) return issue.nodeId;
  if (!g || issue.pointer === undefined) return undefined;
  const segs = pointerSegments(issue.pointer);
  let best: { id: string; depth: number } | undefined;
  for (const n of g.nodes) {
    const ns = pointerSegments(n.pointer);
    if (ns.length === 0 || ns.length > segs.length) continue;
    if (ns.every((s, i) => segs[i] === s) && (!best || ns.length > best.depth)) {
      best = { id: n.id, depth: ns.length };
    }
  }
  return best?.id;
}

/** `<kind>_<n>` with the first n not taken. */
export function uniqueStepId(kind: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let i = 1; ; i++) {
    const id = `${kind}_${i}`;
    if (!used.has(id)) return id;
  }
}
