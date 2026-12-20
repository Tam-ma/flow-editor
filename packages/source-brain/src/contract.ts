import {
  type ActionCatalog,
  type CatalogAction,
  checkSchema,
  type Floor,
  floorProblems,
  type JsonText,
  listed,
  type NodeKind,
  readJson,
  readSchema,
  titleOf,
} from "@flow-editor/core";
import catalogJson from "../contract/activity-catalog.json" with { type: "json" };
import schemaJson from "../contract/brain-flow.schema.json" with { type: "json" };
import elsaJoins from "../contract/elsa-join-modes.json" with { type: "json" };
import type { ReleaseManifest } from "./manifest.ts";
import { INT32_MAX, list, obj } from "./types.ts";

/** Where the Brain contract files are in a product checkout (Tam-ma/tamma). */
export const BRAIN_DIR = "apps/tamma-elsa/flows/brain";
export const BRAIN_SCHEMA_PATH = `${BRAIN_DIR}/schema/brain-flow.schema.json`;
export const BRAIN_CATALOG_PATH = `${BRAIN_DIR}/catalog/activity-catalog.json`;

/** The Tam-ma/tamma commit the copies under contract/ come from (its main after PR #778). */
export const PINNED_COMMIT = "a11ddebacada5bf56f17145ec0bfda1262864b76";

/**
 * The range a number must be in, written out in the flow: the cell refuses a flow that takes it from
 * a variable or loosens it.
 */
export interface BrainSafetyBounds {
  min: number;
  max: number;
  note?: string;
}

export interface BrainInput {
  name: string;
  /** A .NET type name, such as `Int32`, `Boolean`, `String` or `String[]`. */
  type: string;
  /** The first engine whose cell has this input. */
  since_engine: number;
  display_name?: string;
  description?: string;
  default?: unknown;
  safety_bounds?: BrainSafetyBounds;
}

export interface BrainActivityEntry {
  type: string;
  version: number;
  since_engine: number;
  category?: string;
  display_name?: string;
  description?: string;
  inputs: BrainInput[];
  outputs: { name: string; type: string; display_name?: string; description?: string }[];
  /** The ports a connection can leave from; none for a step that ends the flow. */
  outcomes: string[];
  /** Whether the run waits here: for a client, a person or an event. */
  suspends: boolean;
}

/** `catalog/activity-catalog.json`. */
export interface BrainCatalogFile {
  catalog_version: 1;
  engine_version: number;
  engines: {
    engine: number;
    protocol_versions?: string[];
    activities_added?: string[];
    inputs_added?: string[];
  }[];
  activities: BrainActivityEntry[];
  [key: string]: unknown;
}

export interface BrainContract {
  /** The flow schema (JSON Schema draft-07). */
  schema: object;
  catalog: BrainCatalogFile;
  /** The manifests of cell releases, oldest first, when they are known. A checkout has none. */
  releases?: ReleaseManifest[];
  /** `exported`: read from a product checkout; `stub`: the cut-down copies kept here. */
  origin: "stub" | "exported";
}

/** The copies under contract/: the schema, and the activities no single flow owns. */
export const pinnedContract: BrainContract = {
  schema: schemaJson,
  catalog: catalogJson as unknown as BrainCatalogFile,
  origin: "stub",
};

const ENGINE = { type: "integer", minimum: 1, maximum: INT32_MAX };
const NAME = { type: "string", minLength: 1 };
/** Words the editor shows: a text, when it is there. */
const TEXT = { type: "string" };

const CATALOG_SCHEMA = {
  type: "object",
  required: ["catalog_version", "engine_version", "engines", "activities"],
  properties: {
    catalog_version: { const: 1 },
    engine_version: ENGINE,
    engines: {
      type: "array",
      items: { type: "object", required: ["engine"], properties: { engine: ENGINE } },
    },
    activities: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        required: ["type", "version", "since_engine", "inputs", "outputs", "outcomes", "suspends"],
        properties: {
          type: NAME,
          display_name: TEXT,
          description: TEXT,
          version: { type: "integer", minimum: 1 },
          since_engine: ENGINE,
          outcomes: { type: "array", items: NAME },
          suspends: { type: "boolean" },
          outputs: {
            type: "array",
            items: {
              type: "object",
              required: ["name", "type"],
              properties: { name: NAME, type: NAME, display_name: TEXT, description: TEXT },
            },
          },
          inputs: {
            type: "array",
            items: {
              type: "object",
              required: ["name", "type", "since_engine"],
              properties: {
                name: NAME,
                type: NAME,
                display_name: TEXT,
                description: TEXT,
                since_engine: ENGINE,
                safety_bounds: {
                  type: "object",
                  required: ["min", "max"],
                  properties: {
                    min: { type: "number" },
                    max: { type: "number" },
                    note: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

/** The flow schema and the activity catalog of a product checkout, or why they cannot be used. */
export function readBrainContract(
  schemaText: string,
  catalogText: string,
): BrainContract | { error: string } {
  const schema = readBrainSchema(schemaText);
  if ("error" in schema) return { error: `the flow schema: ${schema.error}` };
  const read = readBrainCatalog(catalogText);
  if ("error" in read) return { error: `the activity catalog: ${read.error}` };
  return { schema: schema.schema, catalog: read.catalog, origin: "exported" };
}

/** What every flow has to have, and the forms of a step's values that are checked one by one. */
const FLOW_PARTS = [
  "definitionId",
  "name",
  "version",
  "requires",
  "customProperties",
  "variables",
  "root",
];
const VALUE_FORMS = ["input", "output"];

/**
 * The flow schema, or why it cannot be used. A schema that asks for less than a flow would let any
 * file pass, so it is none.
 */
export function readBrainSchema(text: string): { schema: object } | { error: string } {
  const read = readSchema(text);
  if ("error" in read) return read;
  const { type, required, properties, definitions } = read.schema as Record<string, unknown>;
  const lacks = [
    ...(type === "object" ? [] : ['"type": "object"']),
    ...FLOW_PARTS.filter((f) => !list(required).includes(f) || !obj(obj(properties)?.[f])),
    ...VALUE_FORMS.filter((f) => !obj(obj(definitions)?.[f])).map((f) => `definitions.${f}`),
  ];
  return lacks.length
    ? { error: `it is no schema of a Brain flow: it does not ask for ${lacks.join(", ")}` }
    : read;
}

/** An activity catalog, or why it cannot be used. */
export function readBrainCatalog(text: string): { catalog: BrainCatalogFile } | { error: string } {
  const read = readJson(text);
  if ("error" in read) return read;
  const wrong = checkSchema(CATALOG_SCHEMA, read.value).map(
    (i) => `${i.pointer ? `${i.pointer}: ` : ""}${i.message}`,
  );
  if (wrong.length) return { error: listed(wrong) };
  const catalog = read.value as BrainCatalogFile;
  const seen = new Set<string>();
  for (const a of catalog.activities) {
    if (seen.has(a.type)) wrong.push(`${a.type} is listed twice`);
    seen.add(a.type);
    for (const [what, names] of [
      ["input", a.inputs.map((i) => i.name)],
      ["output", a.outputs.map((o) => o.name)],
      ["outcome", a.outcomes],
    ] as const) {
      const twice = new Set(names.filter((n, i) => names.indexOf(n) !== i));
      wrong.push(...[...twice].map((n) => `${a.type} lists the ${what} ${n} twice`));
    }
    const newest = Math.max(a.since_engine, ...a.inputs.map((i) => i.since_engine));
    if (newest > catalog.engine_version) {
      wrong.push(
        `${a.type} needs engine ${newest}, above the engine its list of activities is for (${catalog.engine_version})`,
      );
    }
    wrong.push(...floorProblems(floorsOf(a), (p) => `the bound on ${p} of ${a.type}`));
  }
  return wrong.length ? { error: listed(wrong) } : { catalog };
}

/** Elsa's activities with a meaning of their own in a graph. */
export const FORK = "Elsa.FlowFork";
export const JOIN = "Elsa.FlowJoin";
export const FLOWCHART = "Elsa.Flowchart";
export const START = "Elsa.Start";
export const FINISH = "Elsa.Finish";
export const COMPLETE = "Elsa.Complete";
const SWITCH = "Elsa.FlowSwitch";
const BRANCHES: ReadonlySet<string> = new Set(["Elsa.FlowDecision", SWITCH]);
/** The activities that start another flow, named by their `workflowDefinitionId`. */
export const CALLS: ReadonlySet<string> = new Set([
  "Elsa.DispatchWorkflow",
  "Elsa.ExecuteWorkflow",
  "Elsa.BulkDispatchWorkflows",
]);
/** The input that names the flow. */
export const CALLEE = "workflowDefinitionId";

/** The kind of step an activity is. One that starts a flow is a call once it names which. */
export function kindOf(a: Pick<BrainActivityEntry, "type" | "suspends">): NodeKind {
  if (a.type === FORK) return "parallel";
  if (a.type === JOIN) return "join";
  if (BRANCHES.has(a.type)) return "branch";
  if (CALLS.has(a.type)) return "call";
  if (a.type === FINISH || a.type === COMPLETE) return "outcome";
  return a.suspends ? "wait" : "action";
}

/** Whether an activity's outcomes come from the step itself, in a way the editor cannot read. */
export const ownOutcomes = (type: string) => type === SWITCH;

const JSON_TYPES: Record<string, string> = {
  String: "string",
  Boolean: "boolean",
  Byte: "integer",
  Int16: "integer",
  Int32: "integer",
  Int64: "integer",
  Single: "number",
  Double: "number",
  Decimal: "number",
};

/** A type without the mark of one that may be empty (`Int32?`). */
export const plainType = (type: string) => (type.endsWith("?") ? type.slice(0, -1) : type);

/** A title of at most this length fits above a field. */
const TITLE = 48;

/**
 * The title of an input or an output: the name the catalog shows it by, its description when that
 * is as short as a title, or else the words of its name.
 */
export function titleFor(i: { name: string; display_name?: string; description?: string }): string {
  const about = i.description?.trim().replace(/\.$/, "");
  if (i.display_name) return i.display_name;
  const short = about && about.length <= TITLE && !/[.(){}[\]|:]/.test(about);
  return short ? about : titleOf(i.name);
}

/**
 * What a text holds that is JSON, by its name, such as `stateJson`. Its bounds say that it has
 * numbers by name; of the others the catalog has no more than a sentence.
 */
function jsonIn(i: BrainInput): JsonText | undefined {
  if (plainType(i.type) !== "String" || (!i.name.endsWith("Json") && !i.safety_bounds)) return;
  if (!i.safety_bounds) return {};
  const { min, max } = i.safety_bounds;
  const number = {
    type: "integer",
    ...(min !== undefined ? { minimum: min } : {}),
    ...(max !== undefined ? { maximum: max } : {}),
  };
  return { of: { type: "object", additionalProperties: number } };
}

/**
 * What Elsa's join can wait for: the catalog gives the type alone, so the modes are those of the Elsa
 * that Brain pins (see contract/elsa-join-modes.json). A flow with another keeps it.
 */
const JOIN_MODES: readonly string[] = elsaJoins.modes;

/** The JSON Schema of an input's value; an empty one for a type the editor does not know. */
function inputSchema(i: BrainInput): Record<string, unknown> {
  const type = plainType(i.type);
  const known = (name: string) =>
    Object.hasOwn(JSON_TYPES, name) ? { type: JSON_TYPES[name] } : undefined;
  const base = type.endsWith("[]")
    ? { type: "array", items: known(type.slice(0, -2)) ?? {} }
    : undefined;
  return {
    title: titleFor(i),
    ...(type === "FlowJoinMode" ? { enum: JOIN_MODES } : (base ?? known(type))),
    ...(i.description ? { description: i.description } : {}),
    ...(i.default !== undefined ? { default: i.default } : {}),
  };
}

/** Whether a bound is on one number, rather than on each number in a JSON text. */
export const isNumeric = (type: string) =>
  ["integer", "number"].includes(JSON_TYPES[plainType(type)] ?? "");

/**
 * The bounds of an activity's inputs. A note may say that low numbers mean something else ("0 or
 * less means no timeout", "below 0 means the default"): those are always allowed. The notes are
 * the only place the catalog says so.
 */
function floorsOf(a: BrainActivityEntry): Floor[] {
  return a.inputs.flatMap((i) => {
    const b = i.safety_bounds;
    if (!b) return [];
    const note = b.note;
    const low = note?.startsWith("0 or less means ")
      ? 1
      : note?.startsWith("below 0 means ")
        ? 0
        : undefined;
    return [
      {
        param: i.name,
        min: b.min,
        max: b.max,
        ...(low !== undefined ? { unset: { below: low } } : {}),
        ...(note !== undefined ? { note } : {}),
      },
    ];
  });
}

/** An action catalog with the Brain catalog's own data, which the Brain checks read. */
export interface BrainActionCatalog extends ActionCatalog {
  brain: { contract: BrainContract; activities: ReadonlyMap<string, BrainActivityEntry> };
}

/**
 * The Brain catalog as the editor's action catalog. Each activity but the flowchart itself is an
 * action. Brain publishes no level, effect or role, so none is claimed. The safety bounds are floors,
 * and the engine table has the engine each activity and input came with, and each kind of step
 * the catalog has an activity for.
 */
export function brainCatalog(contract: BrainContract = pinnedContract): BrainActionCatalog {
  const c = contract.catalog;
  const entries = c.activities.filter((a) => a.type !== FLOWCHART);
  const baseline = Math.min(c.engine_version, ...c.engines.map((e) => e.engine));
  // An activity the catalog does not know is drawn as a plain step, and reported as unknown.
  const features: Record<string, number> = { "kind:action": baseline };
  for (const a of entries) {
    const kind = `kind:${kindOf(a)}`;
    features[kind] = Math.min(features[kind] ?? a.since_engine, a.since_engine);
  }
  for (const a of c.activities) {
    features[`action:${a.type}`] = a.since_engine;
    for (const i of a.inputs) {
      features[`input:${a.type}.${i.name}`] = Math.max(i.since_engine, a.since_engine);
    }
  }
  const actions = entries.map(
    (a): CatalogAction => ({
      id: a.type,
      title: a.display_name ?? a.type,
      inputs: {
        type: "object",
        properties: Object.fromEntries(a.inputs.map((i) => [i.name, inputSchema(i)])),
      },
      outcomes: a.outcomes,
      floors: floorsOf(a),
      jsonTexts: Object.fromEntries(
        a.inputs.flatMap((i) => {
          const json = jsonIn(i);
          return json ? [[i.name, json]] : [];
        }),
      ),
    }),
  );
  return {
    source: "brain",
    origin: contract.origin,
    version: `brain catalog format ${c.catalog_version}, engine ${c.engine_version}`,
    actions,
    flowFloors: [],
    engine: { baseline, current: c.engine_version, features, parts: true },
    brain: { contract, activities: new Map(entries.map((a) => [a.type, a])) },
  };
}

/** The Brain catalog from the pinned contract. */
export const pinnedCatalog: BrainActionCatalog = brainCatalog(pinnedContract);

/** The Brain data of a catalog, falling back to the pinned contract's for a plain one. */
export function brainInfo(catalog: ActionCatalog): BrainActionCatalog["brain"] {
  return (catalog as Partial<BrainActionCatalog>).brain ?? pinnedCatalog.brain;
}
