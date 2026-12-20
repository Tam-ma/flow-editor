import { floorProblems, LEAST, MOST } from "./floors.ts";
import type { ActionCatalog, CatalogAction, OtherAction, SourceId } from "./model.ts";
import { checkSchema, listed, schemaProblems } from "./schema.ts";
import { trackSource, writtenNumber } from "./source-text.ts";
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
      ...Object.fromEntries([...LEAST, ...MOST].map((bound) => [bound, { type: "number" }])),
      chars: { type: "string" },
      zero: { const: "unbounded" },
      unset: { type: "object", required: ["below"], properties: { below: { type: "number" } } },
      note: { type: "string" },
    },
  },
};

const NAME = { type: "string", minLength: 1 };
const TEXT = { type: "string" };
const GROUP = { type: "object", required: ["id", "title"], properties: { id: NAME, title: TEXT } };
const LEVELS = {
  type: "array",
  items: {
    type: "object",
    required: ["level", "title"],
    properties: { level: { type: "integer", minimum: 0 }, title: TEXT, description: TEXT },
  },
};

/** What is only shown, and when it can be. One that cannot is left out: no check rests on it. */
const SHOWN = {
  action: { description: TEXT, group: GROUP },
  callable: {
    matrix_action: NAME,
    outcome_descriptions: { type: "object", additionalProperties: TEXT },
  },
  other: { not_callable_reason: TEXT },
  catalog: { levels: LEVELS },
};

/** What a step needs of the action it runs. An action no flow can call has none of it. */
const CALLABLE_SCHEMA = {
  type: "object",
  required: ["level", "mutating", "inputs", "outcomes", "floors"],
  properties: {
    inputs: { type: "object" },
    outcomes: NAMES,
    floors: FLOORS,
    roles: NAMES,
  },
};

/** What the editor needs of a catalog. A source may publish more. */
const CATALOG_SCHEMA = {
  type: "object",
  required: ["source", "version", "actions", "flowFloors", "engine"],
  properties: {
    source: { type: "string" },
    version: {
      type: ["string", "integer"],
      minLength: 1,
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
    },
    definitionFormat: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
    triggers: {
      type: "array",
      items: { type: "object", required: ["id"], properties: { id: NAME, title: TEXT } },
    },
    // Whatever their shape is: they are not all ids a flow could have.
    built_in: { type: "array", items: NAME },
    flowFloors: FLOORS,
    actions: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "title"],
        properties: {
          id: NAME,
          title: TEXT,
          level: { type: "integer", minimum: 0 },
          mutating: { type: "boolean" },
          callable: { type: "boolean" },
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

/** The value without the fields that are only shown and cannot be read. */
function readable<T extends object>(value: T, shown: Record<string, object>): T {
  const bad = Object.keys(shown).filter(
    (k) => Object.hasOwn(value, k) && checkSchema(shown[k]!, value[k as keyof T]).length,
  );
  if (!bad.length) return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => !bad.includes(k))) as T;
}

/** The fields an action no flow can call is known by, and nothing a step would need. */
function otherAction(a: OtherAction): OtherAction {
  const known = ["id", "title", "level", "mutating", "callable", "description", "group"];
  const keys = [...known, "not_callable_reason"];
  const own = Object.fromEntries(Object.entries(a).filter(([k]) => keys.includes(k)));
  return readable(own as unknown as OtherAction, { ...SHOWN.action, ...SHOWN.other });
}

/**
 * An action catalog a source's repository publishes, or why it cannot be used. The file lists all
 * the actions together; here those with `callable: false` are apart, so no step is offered one.
 * `names` is what the repository may call itself in `source`.
 */
export function readCatalog(
  text: string,
  source: SourceId,
  names: readonly string[] = [source],
): { catalog: ActionCatalog } | { error: string } {
  const read = readJson(text);
  if ("error" in read) return read;
  const problems = (schema: object, value: unknown, base = "") =>
    checkSchema(schema, value, base).map((i) => `${i.pointer ? `${i.pointer}: ` : ""}${i.message}`);
  const wrong = problems(CATALOG_SCHEMA, read.value);
  if (wrong.length) return { error: listed(wrong) };
  const file = read.value as Omit<ActionCatalog, "actions" | "source" | "version"> & {
    source: string;
    version: string | number;
    actions: (CatalogAction | OtherAction)[];
  };
  // As it is written: JavaScript reads 1.99999999999999999 as 2.
  const version = writtenNumber(trackSource(text, file), "version");
  if (version !== undefined && !/^\d+$/.test(version)) {
    return { error: "/version: must be a whole number, written plainly" };
  }
  const actions: CatalogAction[] = [];
  const notCallable: OtherAction[] = [];
  for (const [i, a] of file.actions.entries()) {
    if ("callable" in a && a.callable === false) notCallable.push(otherAction(a));
    else {
      wrong.push(...problems(CALLABLE_SCHEMA, a, `/actions/${i}`));
      actions.push(readable(a as CatalogAction, { ...SHOWN.action, ...SHOWN.callable }));
    }
  }
  if (wrong.length) return { error: listed(wrong) };
  const catalog: ActionCatalog = {
    ...readable(file, SHOWN.catalog),
    source,
    version: String(file.version),
    actions,
    notCallable,
    origin: "exported",
  };
  if (!names.includes(file.source)) {
    wrong.push(`/source: must be ${names.map((n) => `"${n}"`).join(" or ")}`);
  }
  const { baseline, current } = catalog.engine!;
  if (current < baseline) wrong.push("/engine: current is below baseline");
  wrong.push(...floorProblems(catalog.flowFloors, (p) => `the flow floor on ${p}`));
  const ids = new Set<string>();
  for (const a of file.actions) {
    if (ids.has(a.id)) wrong.push(`action ${a.id} is listed twice`);
    ids.add(a.id);
  }
  const triggers = (catalog.triggers ?? []).map((t) => t.id);
  for (const id of new Set(triggers.filter((t, i) => triggers.indexOf(t) !== i))) {
    wrong.push(`trigger ${id} is listed twice`);
  }
  for (const a of actions) {
    wrong.push(...floorProblems(a.floors, (p) => `the floor on ${p} of action ${a.id}`));
    for (const p of schemaProblems(a.inputs)) wrong.push(`the inputs of ${a.id}: ${p}`);
  }
  return wrong.length ? { error: listed(wrong) } : { catalog };
}
