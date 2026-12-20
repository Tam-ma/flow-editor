import {
  type ActionCatalog,
  type ActionFacts,
  type CatalogAction,
  type Floor,
  inputFields,
  type NodeKind,
  type OtherAction,
  type SourceId,
} from "@flow-editor/core";
import {
  type BrainActionCatalog,
  type BrainActivityEntry,
  isNumeric,
  kindOf,
} from "@flow-editor/source-brain";
import type { LiteActionCatalog } from "@flow-editor/source-lite";
import { effectWords, floorWords, inputWords, levelWords } from "./words.ts";

/** How a flow can use an action: as a step, inside a step, or not at all. */
export type Use = "step" | "inside" | "none";

export interface InputFact {
  name: string;
  /** What it takes, in words. */
  takes: string;
  /** Undefined when the source does not say which inputs it needs. */
  required?: boolean;
  description?: string;
  limit?: string;
}

/**
 * An action as the lists and its page show it. What the catalog does not say is left out here, and
 * named in `missing`: nothing is filled in for it.
 */
export interface ActionEntry {
  /** Tells it from the others of its source, of which two lists may share an id. */
  key: string;
  id: string;
  title: string;
  description?: string;
  group?: { id: string; title: string };
  use: Use;
  /** Why it cannot be added as a step. */
  why?: string;
  /** The step that runs it. */
  kind: NodeKind;
  level?: { short: string; long: string; about?: string };
  effect?: string;
  /** The run waits at it. */
  waits?: boolean;
  inputs?: InputFact[];
  /** Limits on something other than one of its inputs. */
  limits: { name: string; text: string }[];
  outcomes?: { name: string; meaning?: string }[];
  outputs?: { name: string; takes: string; description?: string }[];
  roles?: string[];
  /** What its source does not say of it. */
  missing: string[];
  /** The names and numbers behind it, for who wants them. */
  details: [name: string, value: string][];
  /** The catalog's own entry. */
  raw: unknown;
}

/** What a source calls its actions, and what a step of its flows is. */
export interface ActionWords {
  title: string;
  one: string;
  more: string;
}

export const ACTION_WORDS: Record<SourceId, ActionWords> = {
  desktop: { title: "Actions", one: "action", more: "actions" },
  lite: {
    title: "Stage kinds and actions",
    one: "stage kind or action",
    more: "stage kinds and actions",
  },
  brain: { title: "Activities", one: "activity", more: "activities" },
};

/** What is said of an action no flow can call when its source gives no reason. */
export const NO_STEP = "No flow step does this yet";

export const keyOf = (id: string, inside = false) => `${inside ? "inside" : "step"}:${id}`;

type Schema = Record<string, unknown>;

const missingOf = (facts: [name: string, there: boolean][]): string[] =>
  facts.flatMap(([name, there]) => (there ? [] : [name]));

/** The facts every catalog has a place for, whether a flow can call the action or not. */
function common(a: ActionFacts, catalog: ActionCatalog) {
  return {
    id: a.id,
    title: a.title || a.id,
    ...(a.description ? { description: a.description } : {}),
    ...(a.group ? { group: a.group } : {}),
    ...(a.level !== undefined ? { level: levelWords(a.level, catalog.levels) } : {}),
    ...(a.mutating !== undefined ? { effect: effectWords(a.mutating) } : {}),
  };
}

/** Its inputs, each with the limit on it; undefined when the schema names none and may take any. */
function inputsOf(
  schema: Schema,
  limitOf: (name: string) => string | undefined,
): InputFact[] | undefined {
  const { properties, required } = inputFields(schema);
  const names = Object.keys(properties);
  if (!names.length && schema.additionalProperties !== false && !schema.properties) {
    return undefined;
  }
  return names.map((name) => {
    const field = properties[name] as Schema;
    const limit = limitOf(name);
    return {
      name,
      takes: inputWords(field),
      required: required.includes(name),
      ...(typeof field.description === "string" ? { description: field.description } : {}),
      ...(limit ? { limit } : {}),
    };
  });
}

const limitsOf = (floors: readonly Floor[], own: (f: Floor) => boolean) =>
  floors.filter((f) => !own(f)).map((f) => ({ name: f.param, text: floorWords(f) }));

const notes = (floors: readonly Floor[]): [string, string][] =>
  floors.flatMap((f) => (f.note ? [[`Note on ${f.param}`, f.note] as [string, string]] : []));

function desktopEntry(a: CatalogAction, catalog: ActionCatalog): ActionEntry {
  const inputs = inputsOf(a.inputs, (name) => {
    const f = a.floors.find((x) => x.param === name);
    return f && floorWords(f);
  });
  const named = new Set(inputs?.map((i) => i.name));
  const meant = a.outcome_descriptions ?? {};
  const outcomes = a.outcomes.map((name) => ({
    name,
    ...(Object.hasOwn(meant, name) ? { meaning: meant[name]! } : {}),
  }));
  const since = catalog.engine?.features[`action:${a.id}`];
  return {
    ...common(a, catalog),
    key: keyOf(a.id),
    use: "step",
    kind: "action",
    ...(inputs ? { inputs } : {}),
    limits: limitsOf(a.floors, (f) => named.has(f.param)),
    outcomes,
    ...(a.roles?.length ? { roles: a.roles } : {}),
    missing: missingOf([
      ["what it does", !!a.description],
      ["approval level", a.level !== undefined],
      ["whether it changes things", a.mutating !== undefined],
      ["inputs", !!inputs],
      ["what its outcomes mean", outcomes.every((o) => "meaning" in o)],
    ]),
    details: [
      ["Id", a.id],
      ...(a.matrix_action ? [["Approval level of", a.matrix_action] as [string, string]] : []),
      ...(a.level !== undefined ? [["Level", String(a.level)] as [string, string]] : []),
      ...(a.group ? [["Group", a.group.id] as [string, string]] : []),
      ...(since !== undefined ? [["Since engine", String(since)] as [string, string]] : []),
      ...notes(a.floors),
    ],
    raw: a,
  };
}

/** One no flow can call. Nothing is known of its inputs, outcomes or limits, and nothing is said. */
function otherEntry(a: OtherAction, catalog: ActionCatalog): ActionEntry {
  return {
    ...common(a, catalog),
    key: keyOf(a.id),
    use: "none",
    why: a.not_callable_reason || NO_STEP,
    kind: "action",
    limits: [],
    missing: missingOf([
      ["what it does", !!a.description],
      ["approval level", a.level !== undefined],
      ["whether it changes things", a.mutating !== undefined],
    ]),
    details: [
      ["Id", a.id],
      ...(a.level !== undefined ? [["Level", String(a.level)] as [string, string]] : []),
      ...(a.group ? [["Group", a.group.id] as [string, string]] : []),
    ],
    raw: a,
  };
}

const STAGES = { id: "stage_kinds", title: "Stage kinds" };
const CALLS = { id: "actions", title: "Actions inside a stage" };

/**
 * Lite has two lists: the kinds of stage, which are its steps, and the few actions a stage can
 * run. It names outcomes for the first only, and roles and inputs for the second only. What the
 * editor works out for its own checks (whether a stage kind changes things) is not shown as Lite's.
 */
function liteEntries(catalog: LiteActionCatalog): ActionEntry[] {
  const file = catalog.lite.contract.catalog;
  const stages = file.stage_kinds.map((k): ActionEntry => {
    const floors = catalog.actions.find((a) => a.id === k.id)?.floors ?? [];
    return {
      key: keyOf(k.id),
      id: k.id,
      title: k.title || k.id,
      ...(k.description ? { description: k.description } : {}),
      group: STAGES,
      use: "step",
      kind: "action",
      limits: limitsOf(floors, () => false),
      outcomes: k.outcomes.map((o) => ({
        name: o.outcome,
        ...(o.meaning ? { meaning: o.meaning } : {}),
      })),
      missing: missingOf([
        ["what it does", !!k.description],
        ["approval level", false],
        ["whether it changes things", false],
      ]),
      details: [["Id", k.id], ["Lowest client protocol", String(k.min_protocol)], ...notes(floors)],
      raw: k,
    };
  });
  const calls = catalog.lite.calls.map((a): ActionEntry => {
    const given = file.actions.find((x) => x.id === a.id);
    // Only a limit whose path is exactly the input's is on that input.
    const onInput = (f: Floor, name: string) => f.path === `exact_calls[${a.id}].${name}`;
    const inputs = inputsOf(a.inputs, (name) => {
      const f = a.floors.find((x) => onInput(x, name));
      return f && floorWords(f);
    });
    return {
      key: keyOf(a.id, true),
      id: a.id,
      title: a.title || a.id,
      ...(given?.description ? { description: given.description } : {}),
      group: CALLS,
      use: "inside",
      why: "It is no stage of its own: a stage runs it, under Exact calls",
      kind: "action",
      ...(given?.mutating !== undefined ? { effect: effectWords(given.mutating) } : {}),
      ...(inputs ? { inputs } : {}),
      limits: a.floors
        .filter((f) => !inputs?.some((i) => onInput(f, i.name)))
        .map((f) => ({
          name: f.path?.slice(`exact_calls[${a.id}].`.length) ?? f.param,
          text: floorWords(f),
        })),
      ...(a.roles?.length ? { roles: a.roles } : {}),
      missing: missingOf([
        ["what it does", !!given?.description],
        ["approval level", false],
        ["outcomes", false],
      ]),
      details: [["Id", a.id], ...notes(a.floors)],
      raw: given ?? a,
    };
  });
  return [...stages, ...calls];
}

function brainEntry(a: BrainActivityEntry, catalog: BrainActionCatalog): ActionEntry {
  const action = catalog.actions.find((x) => x.id === a.type);
  const floors = action?.floors ?? [];
  const inputs = a.inputs.map((i): InputFact => {
    const f = floors.find((x) => x.param === i.name);
    const limit = f && floorWords(f);
    return {
      name: i.name,
      takes: inputWords({ dotnet: i.type }),
      ...(i.description ? { description: i.description } : {}),
      // A bound on a text is on each number written in it.
      ...(limit ? { limit: isNumeric(i.type) ? limit : `each number in it: ${limit}` } : {}),
    };
  });
  return {
    key: keyOf(a.type),
    id: a.type,
    title: a.display_name || a.type,
    ...(a.description ? { description: a.description } : {}),
    ...(a.category ? { group: { id: a.category, title: a.category } } : {}),
    use: "step",
    kind: kindOf(a),
    waits: a.suspends,
    inputs,
    limits: [],
    outcomes: a.outcomes.map((name) => ({ name })),
    outputs: a.outputs.map((o) => ({
      name: o.name,
      takes: inputWords({ dotnet: o.type }),
      ...(o.description ? { description: o.description } : {}),
    })),
    missing: missingOf([
      ["what it does", !!a.description],
      ["approval level", false],
      ["whether it changes things", false],
      ["which inputs are needed", !a.inputs.length],
      ["what its outcomes mean", !a.outcomes.length],
    ]),
    details: [
      ["Type", a.type],
      ["Version", String(a.version)],
      ["Since engine", String(a.since_engine)],
      ...notes(floors),
    ],
    raw: a,
  };
}

const isLite = (c: ActionCatalog): c is LiteActionCatalog => "lite" in c;
const isBrain = (c: ActionCatalog): c is BrainActionCatalog => "brain" in c;

/** Every action of a catalog, those a flow can use first and otherwise in the catalog's order. */
export function entriesOf(catalog: ActionCatalog): ActionEntry[] {
  if (isLite(catalog)) return liteEntries(catalog);
  if (isBrain(catalog)) {
    return [...catalog.brain.activities.values()].map((a) => brainEntry(a, catalog));
  }
  return [
    ...catalog.actions.map((a) => desktopEntry(a, catalog)),
    ...(catalog.notCallable ?? []).map((a) => otherEntry(a, catalog)),
  ];
}

/** The entries that have every word of a search in their names or what is said of them. */
export function searched(entries: readonly ActionEntry[], query: string): ActionEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...entries];
  return entries.filter((e) => {
    const matrix = e.details.map(([, v]) => v).join(" ");
    const text = `${e.title} ${e.id} ${e.group?.title ?? ""} ${e.description ?? ""} ${matrix}`;
    const all = text.toLowerCase();
    return words.every((w) => all.includes(w));
  });
}

export interface EntryGroup {
  id: string;
  /** Empty when the catalog has no groups at all. */
  title: string;
  entries: ActionEntry[];
  usable: number;
}

/** The entries by group, the groups with something a flow can use first. */
export function grouped(entries: readonly ActionEntry[]): EntryGroup[] {
  const some = entries.some((e) => e.group);
  const groups = new Map<string, EntryGroup>();
  for (const e of entries) {
    const id = e.group?.id ?? "";
    const title = e.group?.title || (some ? e.group?.id || "In no group" : "");
    const g = groups.get(id) ?? { id, title, entries: [], usable: 0 };
    g.entries.push(e);
    if (e.use !== "none") g.usable++;
    groups.set(id, g);
  }
  return [...groups.values()].sort((a, b) => Number(b.usable > 0) - Number(a.usable > 0));
}

/** The line that names what a source does not say; empty when it says all. */
export const missingWords = (e: ActionEntry, source: string): string =>
  e.missing.length ? `Not given by ${source}: ${e.missing.join(", ")}.` : "";
