import {
  type CatalogAction,
  defaultParams,
  inputFields,
  type NodeKind,
  type SourceEditor,
  uniqueStepId,
} from "@flow-editor/core";
import type { EditorStore } from "../store.ts";
import type { ActionEntry } from "./entries.ts";

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/**
 * Gives a step another action, with values for what that one needs. The values it has for inputs
 * the new action takes too are kept when `old` is given.
 */
function withAction<Doc>(
  doc: Doc,
  editor: SourceEditor<Doc>,
  step: { id: string; kind: NodeKind },
  action: CatalogAction,
  old: Record<string, unknown>,
): Doc {
  const fields = editor.stepFields(step.kind);
  const field = fields.find((f) => f.control.type === "action");
  if (!field) throw new Error(`a ${step.kind} step runs no action`);
  const next = editor.setStepField(doc, step.id, field.path, action.id);
  // A source whose steps have no parameters by the catalog keeps the id alone.
  if (!fields.some((f) => f.control.type === "params")) return next;
  const takes = inputFields(action.inputs).properties;
  const params = defaultParams(action);
  for (const [k, v] of Object.entries(old)) if (Object.hasOwn(takes, k)) params[k] = v;
  return editor.setStepField(next, step.id, ["params"], params);
}

/** Sets the action of a step that is there. */
export function setAction(
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>,
  step: { id: string; kind: NodeKind },
  action: CatalogAction,
): boolean {
  return store.edit((d, ed) =>
    withAction(d, ed, step, action, obj(ed.step(d, step.id)?.params) ?? {}),
  );
}

/** The step a new one comes after: the selected one, or else the last. */
// biome-ignore lint/suspicious/noExplicitAny: any source's document
export function afterOf(store: EditorStore<any>): string | null {
  const { doc, selected } = store.getState();
  const ids = doc === null ? [] : (store.editor?.stepIds(doc) ?? []);
  return selected && ids.includes(selected) ? selected : (ids.at(-1) ?? null);
}

/** Adds a step that runs an action after the selected one, and selects it: one step to undo. */
export function addAction(
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>,
  catalog: Parameters<SourceEditor<unknown>["newStep"]>[2],
  entry: ActionEntry,
): boolean {
  const action = catalog.actions.find((a) => a.id === entry.id);
  const { doc } = store.getState();
  if (!action || entry.use !== "step" || doc === null || !store.editor) return false;
  const { kind } = entry;
  const id = uniqueStepId(kind, store.editor.stepIds(doc));
  const after = afterOf(store);
  return store.edit(
    (d, ed) => {
      const added = ed.addStep(d, ed.newStep(kind, id, catalog), after);
      const field = ed.stepFields(kind).find((f) => f.control.type === "action");
      const now = field?.path.reduce<unknown>((v, k) => obj(v)?.[k], ed.step(added, id));
      return now === action.id ? added : withAction(added, ed, { id, kind }, action, {});
    },
    { select: id },
  );
}
