/** The form of a Brain flow's own fields, and of what its steps hand on. */
import { type Choice, type StepField, sameValue, type ValueControl } from "@flow-editor/core";
import {
  type BrainActivityEntry,
  type BrainContract,
  pinnedContract,
  titleFor,
} from "./contract.ts";
import {
  activitiesOf,
  type BrainFlow,
  copyOf,
  heldBy,
  list,
  OWN_FIELDS,
  obj,
  POOLS,
  str,
  variablesOf,
} from "./types.ts";

/** The pools a flow schema knows. */
function poolNames(contract: BrainContract): string[] {
  const schema = contract.schema as { properties?: Record<string, unknown> };
  const props = obj(obj(schema.properties?.customProperties)?.properties);
  return list(obj(obj(props?.[POOLS])?.items)?.enum).filter((x) => typeof x === "string");
}

const TYPES: Choice[] = [
  ["String", "Text"],
  ["Boolean", "Yes or no"],
  ["Int32", "Whole number"],
  ["Int64", "Large whole number"],
  ["Double", "Number"],
  ["Decimal", "Exact decimal number"],
  ["Object", "Any type"],
].map(([value, label]) => ({ value, label: label as string, written: value as string }));

const STORAGE = "Elsa.Workflows.WorkflowInstanceStorageDriver, Elsa.Workflows.Core";

/** Where a flow keeps a variable is the same in every one, but for a few. */
const NEW_VARIABLE = {
  id: "",
  name: "",
  typeName: "String",
  isArray: false,
  value: "",
  storageDriverTypeName: STORAGE,
};

/** What a step's value refers a variable by: the copy of its declaration, or the place of it. */
const referenceOf = (v: unknown) =>
  heldBy(v).kind === "variable"
    ? obj(obj(obj(v)?.expression)?.value)
    : obj(obj(v)?.memoryReference);

/** The steps that take variable `id`, or put something in it. */
function usersOf(doc: BrainFlow, id: string): string[] {
  return activitiesOf(doc).flatMap(({ a }) => {
    const uses = Object.entries(a).some(([name, v]) => {
      return !OWN_FIELDS.has(name) && referenceOf(v)?.id === id;
    });
    return uses ? [str(a.id) ?? "a step without an id"] : [];
  });
}

/**
 * Takes a change of the declared variables to the steps. A step refers to a variable by its id, and
 * an input has a copy of the declaration: both follow, but a copy that differed stays as it is.
 */
export function followVariables(doc: BrainFlow, before: readonly unknown[]): void {
  const after = list(doc.variables);
  const declared = (all: readonly unknown[], id: unknown) =>
    all.filter((v) => obj(v)?.id === id).length;
  // The flowchart's own variables are steps' variables too.
  const rooted = list(obj(doc.root)?.variables);
  // An id a variable gets is checked against every other declaration, whatever it had before.
  const same = before.length === after.length;
  after.forEach((now, i) => {
    const to = str(obj(now)?.id);
    if (!to) return;
    const had = same ? str(obj(before[i])?.id) : undefined;
    const fresh = same ? had !== to : declared(before, to) < declared(after, to);
    if (fresh && declared(after, to) + declared(rooted, to) > 1) {
      throw new Error(`"${to}" is the id of another variable: give this one an id of its own`);
    }
  });
  before.forEach((was, i) => {
    const id = str(obj(was)?.id);
    if (id === undefined) return;
    const renamed = before.length === after.length && declared(after, id) === 0;
    const now = obj(renamed ? after[i] : after.find((v) => obj(v)?.id === id));
    const to = str(now?.id);
    if (renamed && to !== undefined && to !== id) {
      // Whose steps those are then, nobody could say: nothing is changed.
      if (declared(before, id) + declared(rooted, id) > 1) {
        throw new Error(
          `"${id}" is declared more than once, so which steps use this one is not known: change the id in the JSON`,
        );
      }
    }
    if (declared(before, id) !== 1) return;
    if (!now || !to || declared(after, to) !== 1 || sameValue(was, now)) return;
    const copy = copyOf(was as Record<string, unknown>);
    for (const { a } of activitiesOf(doc)) {
      for (const [name, v] of Object.entries(a)) {
        if (OWN_FIELDS.has(name)) continue;
        const at = referenceOf(v);
        if (at?.id !== id) continue;
        const held = obj(obj(v)?.expression);
        if (held && sameValue(at, copy)) {
          // In place, so the copy keeps the order and the text it has.
          const next = copyOf(now);
          for (const k of Object.keys(at)) if (!Object.hasOwn(next, k)) delete at[k];
          for (const [k, x] of Object.entries(next)) if (!sameValue(at[k], x)) at[k] = x;
        } else at.id = to;
      }
    }
  });
}

const firstOf = (type: unknown): ValueControl =>
  // A variable starts as text, whatever its type: the cell reads the number or the yes from it.
  type === "Boolean"
    ? {
        type: "choice",
        options: [
          { value: "true", label: "yes", written: '"true"' },
          { value: "false", label: "no", written: '"false"' },
          { value: "", label: "(empty)" },
        ],
      }
    : { type: "text" };

function variablesControl(doc: BrainFlow): ValueControl {
  return {
    type: "rows",
    noun: "variable",
    start: NEW_VARIABLE,
    note(item) {
      const id = str(obj(item)?.id);
      const used = id ? usersOf(doc, id) : [];
      return used.length ? `used by ${used.join(", ")}` : undefined;
    },
    item: {
      type: "record",
      fields: [
        { name: "name", label: "Variable name", required: true, control: { type: "text" } },
        {
          name: "id",
          label: "Variable id",
          required: true,
          control: { type: "text", mono: true, whole: true },
          hint: "steps refer to it by this; a new one goes to them too",
        },
        {
          name: "typeName",
          label: "Type",
          required: true,
          control: { type: "choice", options: TYPES },
        },
        { name: "isArray", label: "Is a list", control: { type: "flag" } },
        { name: "value", label: "First value", control: (v) => firstOf(v.typeName) },
        {
          name: "storageDriverTypeName",
          label: "Kept by",
          control: { type: "text", mono: true },
          usual: STORAGE,
        },
      ],
    },
  };
}

/** The flow's own fields, as `flow` gives them and `setField` takes them. */
/** The fields of a flow itself, with the pools of the schema of `contract`. */
export const flowFields = (
  doc: BrainFlow,
  flows: readonly string[] = [],
  contract: BrainContract = pinnedContract,
): StepField[] => [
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
    control: {
      type: "value",
      of: {
        type: "entries",
        key: { label: "flow", placeholder: "flow id", suggest: flows },
        value: { type: "text", mono: true, placeholder: "^1.0.0" },
        noun: "flow",
        start: "^1.0.0",
      },
    },
    hint: "a range of versions for each flow it starts",
  },
  {
    path: ["customProperties", POOLS],
    label: "Pools",
    control: {
      type: "value",
      of: {
        type: "checks",
        min: 1,
        options: poolNames(contract).map((value) => ({ value, label: value })),
      },
    },
    required: true,
    hint: "the pools whose cells load it",
  },
  {
    path: ["variables"],
    label: "Variables",
    control: { type: "value", of: variablesControl(doc) },
    required: true,
    hint: "what its steps pass on to each other",
  },
];

/** What the catalog says of an output, where it says more than its title. */
const hintOf = (o: BrainActivityEntry["outputs"][number]) => {
  const about = o.description?.trim().replace(/\.$/, "");
  return about && about !== titleFor(o) ? about : undefined;
};

/** Where each output of a step goes: one of the flow's variables, or nowhere. */
export function outputsField(
  entry: BrainActivityEntry | undefined,
  doc: BrainFlow | undefined,
): StepField {
  const options = [...variablesOf(doc)].map(
    ([value, v]): Choice => ({ value, label: str(v.name) || value }),
  );
  return {
    path: ["outputs"],
    label: "Outputs",
    hint: "the variable each output goes to",
    apart: true,
    control: {
      type: "value",
      of: {
        type: "record",
        fields: (entry?.outputs ?? []).map((o) => ({
          name: o.name,
          label: titleFor(o),
          ...(hintOf(o) ? { hint: hintOf(o) } : {}),
          control: { type: "choice", options },
        })),
      },
    },
  };
}
