import { floorsOf } from "./floors.ts";
import type { ActionCatalog, Floor, SourceId } from "./model.ts";
import { checkSchema, listed, schemaProblems } from "./schema.ts";
import { parseJson } from "./validate.ts";

const ENGINE = { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER - 1 };
const NAMES = { type: "array", items: { type: "string", minLength: 1 } };
const FLOORS = {
  type: "array",
  items: {
    type: "object",
    required: ["param"],
    properties: {
      param: { type: "string", minLength: 1 },
      max: { type: "number" },
      min: { type: "number" },
      note: { type: "string" },
    },
  },
};

/** What the editor needs of a catalog. A source may publish more. */
const CATALOG_SCHEMA = {
  type: "object",
  required: ["source", "version", "actions", "flowFloors", "engine"],
  properties: {
    source: { type: "string" },
    version: { type: "string", minLength: 1 },
    flowFloors: FLOORS,
    actions: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "title", "level", "mutating", "inputs", "outcomes", "floors"],
        properties: {
          id: { type: "string", minLength: 1 },
          title: { type: "string" },
          level: { type: "integer", minimum: 0 },
          mutating: { type: "boolean" },
          inputs: { type: "object" },
          outcomes: NAMES,
          floors: FLOORS,
          roles: NAMES,
        },
      },
    },
    engine: {
      type: "object",
      required: ["baseline", "current", "features"],
      properties: {
        baseline: ENGINE,
        current: ENGINE,
        features: { type: "object", additionalProperties: ENGINE },
      },
    },
  },
};

/** Floors that hold nothing back, or let nothing through. */
function floorProblems(floors: readonly Floor[], what: (param: string) => string): string[] {
  const unbound = floors.filter((f) => f.min === undefined && f.max === undefined);
  return [
    ...unbound.map((f) => `${what(f.param)} sets no bound (max or min)`),
    ...floorsOf(floors)
      .filter((f) => f.min !== undefined && f.max !== undefined && f.min > f.max)
      .map((f) => `${what(f.param)} allows nothing: its min ${f.min} is above its max ${f.max}`),
  ];
}

/** JSON from a contract file, or why it cannot be read. */
export function readJson(text: string): { value: unknown } | { error: string } {
  const { value, issues } = parseJson(text);
  return issues.length ? { error: issues[0]!.message } : { value };
}

/** A JSON Schema from a contract file, or why it cannot be used. */
export function readSchema(text: string): { schema: object } | { error: string } {
  const read = readJson(text);
  if ("error" in read) return read;
  if (!read.value || typeof read.value !== "object") return { error: "a JSON Schema is an object" };
  const problems = schemaProblems(read.value);
  return problems.length ? { error: listed(problems) } : { schema: read.value };
}

/** An action catalog a source's repository publishes, or why it cannot be used. */
export function readCatalog(
  text: string,
  source: SourceId,
): { catalog: ActionCatalog } | { error: string } {
  const read = readJson(text);
  if ("error" in read) return read;
  const wrong = checkSchema(CATALOG_SCHEMA, read.value).map(
    (i) => `${i.pointer ? `${i.pointer}: ` : ""}${i.message}`,
  );
  if (wrong.length) return { error: listed(wrong) };
  const catalog = read.value as ActionCatalog;
  if (catalog.source !== source) wrong.push(`/source: must be "${source}"`);
  const { baseline, current } = catalog.engine!;
  if (current < baseline) wrong.push("/engine: current is below baseline");
  wrong.push(...floorProblems(catalog.flowFloors, (p) => `the flow floor on ${p}`));
  const ids = new Set<string>();
  for (const a of catalog.actions) {
    if (ids.has(a.id)) wrong.push(`action ${a.id} is listed twice`);
    ids.add(a.id);
    wrong.push(...floorProblems(a.floors, (p) => `the floor on ${p} of action ${a.id}`));
    for (const p of schemaProblems(a.inputs)) wrong.push(`the inputs of ${a.id}: ${p}`);
  }
  return wrong.length ? { error: listed(wrong) } : { catalog: { ...catalog, origin: "exported" } };
}
