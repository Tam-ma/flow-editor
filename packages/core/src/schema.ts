import { dereference, type OutputUnit, type Schema, validate } from "@cfworker/json-schema";
import type { Issue, IssueCode } from "./model.ts";
import { oddIntegers } from "./source-text.ts";

/**
 * Schemas are interpreted, never compiled to code: the app's CSP forbids compiling code at run
 * time, and it checks definitions against schemas read from a checkout. The interpreter says
 * which keyword failed and where; the wording here is this module's own.
 */

type Json = Record<string, unknown>;
type Draft = "7" | "2020-12";

const DRAFTS: Record<string, Draft> = {
  "https://json-schema.org/draft/2020-12/schema": "2020-12",
  "http://json-schema.org/draft-07/schema": "7",
};

const DRAFT_NAMES: Record<Draft, string> = { "2020-12": "2020-12", "7": "draft-07" };

/**
 * What each keyword's value must be, as the drafts' metaschemas say (a test holds this table to
 * them). A keyword of one draft only names it: elsewhere it would check nothing.
 */
const KEYWORDS: Record<string, Kind | [Kind, Draft]> = {
  $schema: "draft",
  $id: "string",
  $ref: "string",
  $anchor: ["anchor", "2020-12"],
  type: "type",
  const: "any",
  enum: "list",
  minimum: "number",
  maximum: "number",
  exclusiveMinimum: "number",
  exclusiveMaximum: "number",
  multipleOf: "divisor",
  minLength: "count",
  maxLength: "count",
  pattern: "pattern",
  format: "format",
  minItems: "count",
  maxItems: "count",
  minContains: ["count", "2020-12"],
  maxContains: ["count", "2020-12"],
  uniqueItems: "boolean",
  minProperties: "count",
  maxProperties: "count",
  required: "names",
  dependentRequired: ["names-map", "2020-12"],
  additionalProperties: "schema",
  unevaluatedProperties: ["schema", "2020-12"],
  propertyNames: "schema",
  unevaluatedItems: ["schema", "2020-12"],
  additionalItems: ["schema", "7"],
  contains: "schema",
  not: "schema",
  if: "schema",
  // biome-ignore lint/suspicious/noThenProperty: a JSON Schema keyword
  then: "schema",
  else: "schema",
  items: "items",
  prefixItems: ["schema-list", "2020-12"],
  allOf: "schema-list",
  anyOf: "schema-list",
  oneOf: "schema-list",
  properties: "schema-map",
  patternProperties: "schema-map",
  dependentSchemas: ["schema-map", "2020-12"],
  $defs: ["schema-map", "2020-12"],
  definitions: "schema-map",
  dependencies: "dependencies",
};

/** Keywords that say something about a schema and check nothing. So does any `x-` one. */
const ANNOTATIONS: Record<string, Kind> = {
  $comment: "string",
  title: "string",
  description: "string",
  default: "any",
  examples: "list",
  deprecated: "boolean",
  readOnly: "boolean",
  writeOnly: "boolean",
  contentEncoding: "string",
  contentMediaType: "string",
};

type Kind =
  | "any"
  | "string"
  | "draft"
  | "anchor"
  | "type"
  | "list"
  | "number"
  | "divisor"
  | "count"
  | "boolean"
  | "pattern"
  | "format"
  | "names"
  | "names-map"
  | "schema"
  | "items"
  | "schema-list"
  | "schema-map"
  | "dependencies";

const signed = (bits: number) => [-(1n << BigInt(bits - 1)), (1n << BigInt(bits - 1)) - 1n];
const unsigned = (bits: number) => [0n, (1n << BigInt(bits)) - 1n];
/** The integer formats Rust's schema generator writes, each with its smallest and largest value. */
const INTEGERS = new Map<unknown, bigint[]>([
  ["int8", signed(8)],
  ["int16", signed(16)],
  ["int32", signed(32)],
  ["int64", signed(64)],
  ["int", signed(64)],
  ["uint8", unsigned(8)],
  ["uint16", unsigned(16)],
  ["uint32", unsigned(32)],
  ["uint64", unsigned(64)],
  ["uint", unsigned(64)],
]);
/** The formats of any number: what JSON holds, so nothing to check. */
const FLOATS = new Set(["float", "double"]);

/** The string formats the interpreter checks. It would pass over any other in silence. */
const FORMATS = new Set([
  "date",
  "time",
  "date-time",
  "duration",
  "email",
  "hostname",
  "ipv4",
  "ipv6",
  "uri",
  "uri-reference",
  "uri-template",
  "uuid",
  "json-pointer",
  "relative-json-pointer",
  "regex",
]);

const TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);

const isObject = (v: unknown): v is Json =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const own = (o: object, key: string) => Object.hasOwn(o, key);
const encodeToken = (key: string | number) =>
  String(key).replaceAll("~", "~0").replaceAll("/", "~1");
const decodeToken = (token: string) => token.replaceAll("~1", "/").replaceAll("~0", "~");

interface Compiled {
  schema: Schema;
  draft: Draft;
  /** Every schema by its absolute URI. */
  lookup: Record<string, Schema | boolean>;
  problems: string[];
}

/** Where relative references start from, when a schema has no `$id`. Never fetched. */
const BASE = new URL("https://flow-editor.invalid/schema");

const isName = (v: unknown) => typeof v === "string";
const isNames = (v: unknown) => Array.isArray(v) && v.every(isName) && new Set(v).size === v.length;
const isPattern = (v: unknown) => {
  try {
    new RegExp(v as string, "u");
    return typeof v === "string";
  } catch {
    return false;
  }
};
const draftOf = (v: unknown): Draft | undefined => {
  const name = typeof v === "string" ? v.replace(/#$/, "") : "";
  return own(DRAFTS, name) ? DRAFTS[name] : undefined;
};

/**
 * An integer format as the bounds it stands for, which the interpreter checks. Both are read as
 * doubles, as every value is: beyond 2^53 a value next to the bound may be the bound itself, and
 * passes.
 */
function withRange(s: Schema): void {
  const range = INTEGERS.get(s.format);
  if (!range) return;
  const [minimum, maximum] = range.map(Number);
  const types = [s.type ?? "number"].flat();
  const whole = types.includes("number") ? { multipleOf: 1 } : {};
  s.allOf = [...(s.allOf ?? []), { format: s.format, minimum, maximum, ...whole }];
  delete s.format;
}

const unusable = (problems: string[]): Compiled => ({
  schema: {},
  draft: "2020-12",
  lookup: {},
  problems,
});

/** Prepares a private copy of a schema: its references resolved, and what is wrong with it. */
function prepare(source: object): Compiled {
  if (!isObject(source)) return unusable(["a JSON Schema is an object"]);
  const draft = source.$schema === undefined ? "2020-12" : draftOf(source.$schema);
  if (!draft) {
    const named = JSON.stringify(source.$schema);
    return unusable([`/$schema: ${named} is not a draft this editor knows (2020-12 or draft-07)`]);
  }
  const problems: string[] = [];
  const bad = (at: string, why: string) => problems.push(`${at}: ${why}`);
  const schema = structuredClone(source) as Schema;
  /** Every schema in the file, with its place. */
  const places = new Map<Schema, string>();

  const visit = (s: unknown, at: string): void => {
    if (typeof s === "boolean") return;
    if (!isObject(s)) {
      bad(at, "a schema is an object or a boolean");
      return;
    }
    places.set(s as Schema, at);
    for (const [key, value] of Object.entries(s)) {
      const here = `${at}/${encodeToken(key)}`;
      if (key.startsWith("x-")) {
        // Gone from the copy: no reference can lead into what nobody checks.
        delete s[key];
        continue;
      }
      const known = own(KEYWORDS, key)
        ? KEYWORDS[key]
        : own(ANNOTATIONS, key)
          ? ANNOTATIONS[key]
          : undefined;
      const [kind, only]: [Kind?, Draft?] = Array.isArray(known) ? known : [known, draft];
      if (!kind || only !== draft) {
        bad(here, `this is not a keyword of JSON Schema ${DRAFT_NAMES[draft]}`);
      } else keyword(key, kind, value, here);
    }
  };
  const list = (v: unknown, at: string) => {
    if (!Array.isArray(v) || !v.length) bad(at, "must be a list of schemas");
    else
      v.forEach((s, i) => {
        visit(s, `${at}/${i}`);
      });
  };

  const keyword = (key: string, kind: Kind, v: unknown, at: string): void => {
    const need = (ok: boolean, what: string) => {
      if (!ok) bad(at, `must be ${what}`);
      return ok;
    };
    switch (kind) {
      case "any":
        break;
      case "string":
        need(isName(v), "a string");
        if (key === "$id" && draft !== "7" && isName(v) && /#./.test(v as string)) {
          bad(at, "must have no fragment");
        }
        break;
      case "draft":
        if (draftOf(v) !== draft) bad(at, "must be the draft of the whole file");
        break;
      case "anchor":
        need(isName(v) && /^[A-Za-z_][-A-Za-z0-9._]*$/.test(v as string), "an anchor name");
        break;
      case "type":
        need(
          Array.isArray(v)
            ? v.length > 0 && isNames(v) && v.every((t) => TYPES.has(t))
            : TYPES.has(v as string),
          "a JSON type, or a list of them",
        );
        break;
      case "list":
        need(Array.isArray(v), "a list");
        // Draft-07 asks for values, each once; 2020-12 does not.
        if (key === "enum" && draft === "7" && Array.isArray(v)) {
          need(v.length > 0 && new Set(v.map(sortedJson)).size === v.length, "values, each once");
        }
        break;
      case "number":
        need(typeof v === "number", "a number");
        break;
      case "divisor":
        need(typeof v === "number" && v > 0, "a number above 0");
        break;
      case "count":
        need(Number.isInteger(v) && (v as number) >= 0, "a whole number of 0 or more");
        break;
      case "boolean":
        need(typeof v === "boolean", "true or false");
        break;
      case "pattern":
        need(isPattern(v), "a regular expression");
        break;
      case "format":
        if (!need(isName(v), "a string")) break;
        if (!FORMATS.has(v as string) && !FLOATS.has(v as string) && !INTEGERS.has(v)) {
          bad(at, `${JSON.stringify(v)} is not a format this editor can check`);
        }
        break;
      case "names":
        need(isNames(v), "a list of names, each once");
        break;
      case "names-map":
        need(isObject(v) && Object.values(v).every(isNames), "a list of names for each field");
        break;
      case "items":
        if (draft === "7" && Array.isArray(v)) list(v, at);
        else visit(v, at);
        break;
      case "schema":
        visit(v, at);
        break;
      case "schema-list":
        list(v, at);
        break;
      case "schema-map":
      case "dependencies":
        if (!need(isObject(v), "an object of schemas")) break;
        for (const [name, s] of Object.entries(v as Json)) {
          if (key === "patternProperties" && !isPattern(name)) {
            bad(at, `"${name}" must be a regular expression`);
          }
          if (kind !== "dependencies" || !isNames(s)) visit(s, `${at}/${encodeToken(name)}`);
        }
    }
  };

  visit(schema, "");
  if (problems.length) return unusable(problems);
  for (const s of places.keys()) withRange(s);
  const c: Compiled = { schema, draft, lookup: dereference(schema, undefined, BASE), problems };
  for (const [s, at] of places) {
    const anchor = s.$anchor ?? (s.$id?.startsWith("#") ? s.$id.slice(1) : undefined);
    const base = s.__absolute_uri__?.replace(/#.*/, "");
    if (anchor !== undefined && c.lookup[`${base}#${anchor}`] !== s) {
      bad(at, `the anchor "${anchor}" names two schemas`);
    }
    if (s.$ref !== undefined && target(c, s) === undefined) {
      bad(`${at}/$ref`, `${JSON.stringify(s.$ref)} names no schema in this file`);
    }
  }
  if (problems.length) return c;
  for (const at of loops(c, places)) {
    bad(at, "this refers back to itself without looking at any part of the value");
  }
  return c;
}

/** The schema a `$ref` names. */
const target = (c: Compiled, s: Schema) => c.lookup[s.__absolute_ref__ ?? ""];

/** Where a schema applies itself to the same value again: checking it would never end. */
function loops(c: Compiled, places: Map<Schema, string>): string[] {
  const found: string[] = [];
  const done = new Set<unknown>();
  const open = new Set<unknown>();
  const enter = (s: unknown, from: string): void => {
    if (!isObject(s) || done.has(s)) return;
    if (open.has(s)) {
      found.push(from);
      return;
    }
    open.add(s);
    const at = places.get(s as Schema) ?? "";
    if (s.$ref !== undefined) enter(target(c, s as Schema), `${at}/$ref`);
    // In draft-07 nothing beside a $ref counts.
    if (s.$ref === undefined || c.draft !== "7") {
      for (const key of ["allOf", "anyOf", "oneOf"]) {
        ((s[key] ?? []) as unknown[]).forEach((x, i) => {
          enter(x, `${at}/${key}/${i}`);
        });
      }
      enter(s.not, `${at}/not`);
      if (s.if !== undefined)
        for (const key of ["if", "then", "else"]) enter(s[key], `${at}/${key}`);
      for (const key of ["dependentSchemas", "dependencies"]) {
        for (const [name, x] of Object.entries((s[key] ?? {}) as Json)) {
          enter(x, `${at}/${key}/${encodeToken(name)}`);
        }
      }
    }
    open.delete(s);
    done.add(s);
  };
  for (const [s, at] of places) enter(s, at);
  return found;
}

const prepared = new WeakMap<object, Compiled>();

function compiled(schema: object): Compiled {
  let c = prepared.get(schema);
  if (!c) {
    try {
      c = prepare(schema);
    } catch (e) {
      // Nested too deep, or an id or reference that is no URI.
      c = unusable([e instanceof Error ? e.message : String(e)]);
    }
    prepared.set(schema, c);
  }
  return c;
}

/** Why a schema cannot be used, each with its place in it; empty when it can. */
export function schemaProblems(schema: object): string[] {
  return [...compiled(schema).problems];
}

/** A list of problems as one line: the first few, and how many more there are. */
export const listed = (problems: readonly string[]): string =>
  problems.length > 4
    ? `${problems.slice(0, 3).join("; ")}; and ${problems.length - 3} more`
    : problems.join("; ");

/** The fields an object schema names, for a form: each field's schema without its references. */
export interface InputFields {
  properties: Record<string, Json>;
  required: string[];
}

const without = (fields: Json, taken: unknown): Json =>
  Object.fromEntries(Object.entries(fields).filter(([k]) => !isObject(taken) || !own(taken, k)));

/** What a schema says itself, then what the schemas it refers to or joins (`allOf`) add. */
function flat(c: Compiled, s: unknown, within: ReadonlySet<unknown> = new Set()): Json {
  // A schema that refers to itself has no end: what it says is kept, and the rest is any value.
  if (!isObject(s) || within.has(s)) return {};
  const inside = new Set(within).add(s);
  const { $ref, $defs: _d, definitions: _e, allOf, ...out } = s;
  const parts = [...($ref === undefined ? [] : [target(c, s as Schema)]), ...((allOf as []) ?? [])];
  for (const part of parts) {
    for (const [key, value] of Object.entries(flat(c, part, inside))) {
      if (key === "properties") {
        out.properties = { ...(out.properties as Json), ...without(value as Json, out.properties) };
      } else if (key === "required") {
        out.required = [
          ...new Set([...((out.required as string[]) ?? []), ...(value as string[])]),
        ];
      } else if (!own(out, key)) out[key] = value;
    }
  }
  return out;
}

/** The fields of an action's `inputs`, wherever in that schema they are. */
export function inputFields(inputs: unknown): InputFields {
  if (!isObject(inputs)) return { properties: {}, required: [] };
  const c = compiled(inputs);
  const root = flat(c, c.schema);
  const properties: InputFields["properties"] = {};
  for (const [name, s] of Object.entries((root.properties ?? {}) as Json)) {
    const field = flat(c, s);
    if (field.items !== undefined) field.items = flat(c, field.items);
    properties[name] = field;
  }
  return { properties, required: (root.required ?? []) as string[] };
}

/** Keywords whose failure only says a part did not match; that part's own errors say why. */
const CONTAINERS = new Set([
  "$ref",
  "properties",
  "patternProperties",
  "additionalProperties",
  "unevaluatedProperties",
  "dependentSchemas",
  "prefixItems",
  "items",
  "additionalItems",
  "unevaluatedItems",
  "allOf",
]);

/** Combining keywords: reported only when nothing says more. */
const WRAPPERS = new Set(["if", "anyOf", "oneOf"]);

const MAPS = new Set([
  "properties",
  "patternProperties",
  "dependentSchemas",
  "dependencies",
  "$defs",
  "definitions",
]);

/** The parts of one of the interpreter's locations (a URI fragment). */
const tokens = (location: string): string[] =>
  location
    .slice(1)
    .split("/")
    .slice(1)
    .map((t) => decodeToken(decodeURIComponent(t)));

/**
 * The schema that holds the keyword at a location, and whether the location is inside a
 * `propertyNames`: there the value checked is a field's name, and the issue is about its object.
 */
function holder(c: Compiled, location: string): { node: Json; inName: boolean } {
  const path = tokens(location);
  // biome-ignore lint/suspicious/noExplicitAny: walks any part of a schema
  let node: any = c.schema;
  let inName = false;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]!;
    if (key === "$ref") node = target(c, node);
    else if (MAPS.has(key) || Array.isArray(node[key])) node = node[key][path[++i]!];
    else node = node[key];
    if (key === "propertyNames") inName = true;
  }
  return { node, inName };
}

function valueAt(root: unknown, path: string[]): unknown {
  // biome-ignore lint/suspicious/noExplicitAny: walks any part of a document
  return path.reduce((v: any, key) => v?.[key], root);
}

const isType = (v: unknown, type: unknown) =>
  type === "integer" ? Number.isInteger(v) : type === (v === null ? "null" : typeof v);

/**
 * The pair of equal items `uniqueItems` names, if any. Items that must be scalars are compared
 * only when they are: one of the wrong type has an issue of its own.
 */
function duplicates(list: unknown[], items: unknown): string[] {
  const types = isObject(items) ? [items.type ?? []].flat() : [];
  const scalars = types.length > 0 && !types.includes("object") && !types.includes("array");
  const keys = list.map(sortedJson);
  const say = (a: number, b: number) => [
    `must NOT have duplicate items (items ## ${a} and ${b} are identical)`,
  ];
  if (scalars) {
    const seen = new Map<string, number>();
    for (let i = list.length - 1; i >= 0; i--) {
      if (!types.some((t) => isType(list[i], t))) continue;
      const later = seen.get(keys[i]!);
      if (later !== undefined) return say(later, i);
      seen.set(keys[i]!, i);
    }
    return [];
  }
  for (let i = list.length - 1; i > 0; i--) {
    const j = keys.lastIndexOf(keys[i]!, i - 1);
    if (j >= 0) return say(j, i);
  }
  return [];
}

const sortedJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    isObject(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x,
  );

/** What a failed keyword says, one message per thing wrong. */
function messages(keyword: string, schema: Json, value: unknown): string[] {
  const s = schema[keyword];
  const json = (v: unknown) => JSON.stringify(v);
  // A bound of an integer format, in full: the double it is checked as may be off by a little.
  const [least, most] = INTEGERS.get(schema.format) ?? [s, s];
  switch (keyword) {
    case "type":
      return [`must be ${[s].flat().join(",")}`];
    case "const":
      return [`must be ${json(s)}`];
    case "enum":
      return [`must be one of ${(s as unknown[]).map(json).join(", ")}`];
    case "required":
      return (s as string[])
        .filter((name) => !own(value as Json, name))
        .map((name) => `missing field "${name}"`);
    case "dependentRequired":
    case "dependencies":
      return Object.entries(s as Json)
        .filter(([name]) => own(value as Json, name))
        .flatMap(([name, needs]) =>
          Array.isArray(needs) && needs.some((n) => !own(value as Json, n))
            ? [
                `must have ${needs.length === 1 ? "property" : "properties"} ${needs.join(", ")} when property ${name} is present`,
              ]
            : [],
        );
    case "minimum":
      return [`must be >= ${least}`];
    case "maximum":
      return [`must be <= ${most}`];
    case "exclusiveMinimum":
      return [`must be > ${s}`];
    case "exclusiveMaximum":
      return [`must be < ${s}`];
    case "multipleOf":
      return [`must be multiple of ${s}`];
    case "minLength":
      return [`must have at least ${s} characters`];
    case "maxLength":
      return [`must have at most ${s} characters`];
    case "minItems":
      return [`must have at least ${s} items`];
    case "maxItems":
      return [`must have at most ${s} items`];
    case "minProperties":
      return [`must have at least ${s} fields`];
    case "maxProperties":
      return [`must have at most ${s} fields`];
    case "pattern":
      return [`does not have the form ${s}`];
    case "format":
      return [`must be a valid ${s}`];
    case "uniqueItems":
      return duplicates(value as unknown[], schema.items);
    case "contains":
    case "minContains":
    case "maxContains": {
      const max = schema.maxContains === undefined ? "" : ` and no more than ${schema.maxContains}`;
      return [`must contain at least ${schema.minContains ?? 1}${max} valid item(s)`];
    }
    case "propertyNames":
      return ["has a field whose name is not allowed"];
    case "not":
      return ["has a shape that is ruled out here"];
    case "anyOf":
      return ["has none of the shapes allowed here"];
    case "oneOf":
      return ["has none of the shapes allowed here, or more than one"];
    default:
      return [`does not match ${keyword}`];
  }
}

interface Finding {
  keyword: string;
  path: string[];
  message: string;
}

/** Keywords whose result turns on the whole value, so on any part of it that is not known. */
const WHOLE = new Set([
  "enum",
  "const",
  "uniqueItems",
  "contains",
  "minContains",
  "maxContains",
  "not",
  "anyOf",
  "oneOf",
  "if",
]);
/** Keywords whose schemas may fail without the value being wrong. */
const CHOICES = new Set(["anyOf", "oneOf", "not", "if", "then", "else", "contains"]);
/** Keywords that apply a schema to the same value, not to a part of it. */
const IN_PLACE = new Set([
  "$ref",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "if",
  "then",
  "else",
  "dependentSchemas",
  "dependencies",
]);

/**
 * Whether a failure may be due to a part of the value that is not known yet (`holes`, each the
 * path to one), so that it says nothing. Anything else is wrong whatever goes there.
 */
function unsure(
  c: Compiled,
  u: { keyword: string; keywordLocation: string },
  at: string[],
  holes: string[][],
) {
  const within = (a: string[], b: string[]) => a.every((key, i) => b[i] === key);
  if (holes.some((h) => within(h, at))) return true;
  const holds = (part: string[]) => holes.some((h) => within(part, h));
  if (WHOLE.has(u.keyword) && holds(at)) return true;
  const path = tokens(u.keywordLocation);
  let depth = 0;
  // biome-ignore lint/suspicious/noExplicitAny: walks any part of a schema
  let node: any = c.schema;
  for (let i = 0; i < path.length; i++) {
    const key = path[i]!;
    const part = at.slice(0, depth);
    if (CHOICES.has(key) && holds(part)) return true;
    // What was looked at already turns on whether the other schemas for this value held.
    if (key.startsWith("unevaluated") && holds(part) && [...IN_PLACE].some((k) => own(node, k))) {
      return true;
    }
    const next = key === "$ref" ? target(c, node) : node[key];
    node = MAPS.has(key) || Array.isArray(next) ? next?.[path[++i] ?? ""] : next;
    if (!isObject(node)) break;
    if (!IN_PLACE.has(key)) depth++;
  }
  return false;
}

/** What the interpreter reported, in this module's words. */
function findings(c: Compiled, value: unknown, units: OutputUnit[], holes: string[][]): Finding[] {
  const out: Finding[] = [];
  const ended = new Set<string>();
  units.forEach((u, i) => {
    const path = tokens(u.instanceLocation);
    if (holes.length && unsure(c, u.keyword === "false" ? (units[i - 1] ?? u) : u, path, holes)) {
      return;
    }
    if (u.keyword === "false") {
      // A part that allows nothing. The keyword that holds it was reported just before.
      const before = units[i - 1];
      const parent = path.slice(0, -1);
      const say = (message: string, at = parent) =>
        out.push({ keyword: before?.keyword ?? "false", path: at, message });
      switch (before?.keyword) {
        case "additionalProperties":
          say(`unknown field "${path.at(-1)}"`);
          return;
        case "unevaluatedProperties":
          say("has a field that is not known here");
          return;
        case "items":
        case "additionalItems": {
          const { node } = holder(c, before.keywordLocation);
          const tuple = before.keyword === "items" ? node.prefixItems : node.items;
          if (!Array.isArray(tuple)) break;
          say(`must have at most ${tuple.length} items`);
          return;
        }
        case "unevaluatedItems":
          // One unit per item: the first is where the items that were looked at end.
          if (ended.has(before.instanceLocation)) return;
          ended.add(before.instanceLocation);
          say(`must have at most ${path.at(-1)} items`);
          return;
        case "propertyNames":
          say("is not allowed here");
          return;
      }
      say("is not allowed here", path);
      return;
    }
    if (CONTAINERS.has(u.keyword)) return;
    const { node, inName } = holder(c, u.keywordLocation);
    const at = inName ? path.slice(0, -1) : path;
    if (u.keyword === "if") {
      out.push({
        keyword: "if",
        path: at,
        message: "does not go with the other fields here",
      });
      return;
    }
    for (const message of messages(u.keyword, node, inName ? path.at(-1) : valueAt(value, path))) {
      out.push({ keyword: u.keyword, path: at, message });
    }
  });
  return out;
}

/**
 * The numbers in `value` that a schema wants whole and a reader of 64-bit integers would not take
 * ({@link oddIntegers}), each with its pointer and its text. To JSON Schema 2.0 is an integer.
 */
export function unreadIntegers(
  schema: object,
  value: unknown,
): { pointer: string; written: string }[] {
  const odd = oddIntegers(value);
  const c = compiled(schema);
  if (!odd.length || c.problems.length) return [];
  // With a decimal in each place, the schema itself says where only a whole number does.
  const copy = structuredClone(value);
  for (const { path } of odd) {
    Reflect.set(valueAt(copy, path.slice(0, -1)) as object, path.at(-1)!, 0.5);
  }
  let found: Finding[];
  try {
    found = findings(c, copy, validate(copy, c.schema, c.draft, c.lookup, false).errors, []);
  } catch {
    return []; // checkSchema says that it could not be checked
  }
  const wrong = new Set(
    found
      .filter((f) => f.keyword === "type" && /\binteger\b/.test(f.message))
      .map((f) => f.path.map((t) => `/${encodeToken(t)}`).join("")),
  );
  return odd
    .map(({ path, written }) => ({
      pointer: path.map((t) => `/${encodeToken(t)}`).join(""),
      written,
    }))
    .filter((x) => wrong.has(x.pointer));
}

/**
 * Checks `value` against a JSON Schema (draft 2020-12, or draft-07 when it says so). Each issue
 * carries the pointer of the value it is about, prefixed with `base`. A schema that cannot be
 * used fails what it was to check, with one error. `unknown` holds pointers to the parts of
 * `value` that are not known yet (any JSON value stands there): only what is wrong whatever they
 * turn out to be is reported.
 */
export function checkSchema(
  schema: object,
  value: unknown,
  base = "",
  code: IssueCode = "schema",
  unknown: readonly string[] = [],
): Issue[] {
  const c = compiled(schema);
  if (c.problems.length) {
    const message = `could not be checked, as the rules for it are wrong: ${listed(c.problems)}`;
    return [{ code, severity: "error", message, pointer: base }];
  }
  let all: Finding[];
  try {
    const result = validate(value, c.schema, c.draft, c.lookup, false);
    if (result.valid) return [];
    const holes = unknown.map((p) => p.split("/").slice(1).map(decodeToken));
    all = findings(c, value, result.errors, holes);
    if (!all.length && !holes.length)
      all = [{ keyword: "", path: [], message: "does not have the shape it must have" }];
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    const message = `could not be checked: ${why}`;
    return [{ code, severity: "error", message, pointer: base }];
  }
  const specific = all.filter((f) => !WRAPPERS.has(f.keyword));
  const seen = new Set<string>();
  const issues: Issue[] = [];
  for (const f of specific.length ? specific : all) {
    const pointer = base + f.path.map((t) => `/${encodeToken(t)}`).join("");
    // Alike in words is not the same problem: each rule says its own.
    const key = `${pointer}\u0000${f.keyword}\u0000${f.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ code, severity: "error", message: f.message, pointer });
  }
  return issues;
}
