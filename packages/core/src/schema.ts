import { dereference, type OutputUnit, type Schema, validate } from "@cfworker/json-schema";
import type { Issue, IssueCode } from "./model.ts";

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

/** What each keyword's value must be. A keyword not listed is ignored, as the standard says. */
const KEYWORDS: Record<string, Kind> = {
  $id: "string",
  $ref: "string",
  $anchor: "string",
  type: "type",
  enum: "list",
  minimum: "number",
  maximum: "number",
  exclusiveMinimum: "number",
  exclusiveMaximum: "number",
  multipleOf: "number",
  minLength: "count",
  maxLength: "count",
  pattern: "pattern",
  minItems: "count",
  maxItems: "count",
  minContains: "count",
  maxContains: "count",
  uniqueItems: "boolean",
  minProperties: "count",
  maxProperties: "count",
  required: "names",
  dependentRequired: "names-map",
  additionalProperties: "schema",
  unevaluatedProperties: "schema",
  propertyNames: "schema",
  unevaluatedItems: "schema",
  additionalItems: "schema",
  contains: "schema",
  not: "schema",
  if: "schema",
  // biome-ignore lint/suspicious/noThenProperty: a JSON Schema keyword
  then: "schema",
  else: "schema",
  items: "schema-or-list",
  prefixItems: "schema-list",
  allOf: "schema-list",
  anyOf: "schema-list",
  oneOf: "schema-list",
  properties: "schema-map",
  patternProperties: "schema-map",
  dependentSchemas: "schema-map",
  $defs: "schema-map",
  definitions: "schema-map",
  dependencies: "dependencies",
};

type Kind =
  | "string"
  | "type"
  | "list"
  | "number"
  | "count"
  | "boolean"
  | "pattern"
  | "names"
  | "names-map"
  | "schema"
  | "schema-or-list"
  | "schema-list"
  | "schema-map"
  | "dependencies";

/** Keywords the interpreter would pass over in silence. */
const UNSUPPORTED = ["$dynamicRef", "$recursiveRef"];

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
const isNames = (v: unknown) => Array.isArray(v) && v.every(isName);
const isPattern = (v: unknown) => {
  try {
    new RegExp(v as string, "u");
    return typeof v === "string";
  } catch {
    return false;
  }
};

/** Prepares a private copy of a schema: its references resolved, and what is wrong with it. */
function prepare(source: object): Compiled {
  const problems: string[] = [];
  const refs: [Schema, string][] = [];
  const bad = (at: string, why: string) => problems.push(`${at}: ${why}`);

  const visit = (s: unknown, at: string): void => {
    if (typeof s === "boolean") return;
    if (!isObject(s)) {
      bad(at, "a schema is an object or a boolean");
      return;
    }
    // Formats are not checked: they say what a string is for.
    delete s.format;
    for (const key of UNSUPPORTED) {
      if (own(s, key)) bad(`${at}/${key}`, "this keyword is not supported");
    }
    for (const [key, value] of Object.entries(s)) {
      if (own(KEYWORDS, key)) keyword(key, KEYWORDS[key]!, value, `${at}/${key}`);
    }
    if (typeof s.$ref === "string") refs.push([s as Schema, `${at}/$ref`]);
  };
  const list = (v: unknown[], at: string) => {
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
      case "string":
        need(isName(v), "a string");
        break;
      case "type":
        need(
          Array.isArray(v) ? v.length > 0 && v.every((t) => TYPES.has(t)) : TYPES.has(v as string),
          "a JSON type, or a list of them",
        );
        break;
      case "list":
        need(Array.isArray(v), "a list");
        break;
      case "number":
        need(typeof v === "number" && (key !== "multipleOf" || v > 0), "a number");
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
      case "names":
        need(isNames(v), "a list of names");
        break;
      case "names-map":
        need(isObject(v) && Object.values(v).every(isNames), "a list of names for each field");
        break;
      case "schema":
        visit(v, at);
        break;
      case "schema-or-list":
        if (Array.isArray(v)) list(v, at);
        else visit(v, at);
        break;
      case "schema-list":
        if (need(Array.isArray(v) && v.length > 0, "a list of schemas")) list(v as unknown[], at);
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

  const none: Compiled = { schema: {}, draft: "2020-12", lookup: {}, problems };
  if (!isObject(source)) {
    problems.push("a JSON Schema is an object");
    return none;
  }
  const schema = structuredClone(source) as Schema;
  const named = schema.$schema;
  const draft = named === undefined ? "2020-12" : DRAFTS[String(named).replace(/#$/, "")];
  if (!draft) {
    bad("/$schema", `${JSON.stringify(named)} is not a draft this editor knows (2020-12 or 07)`);
    return none;
  }
  visit(schema, "");
  if (problems.length) return none;
  let lookup: Compiled["lookup"];
  try {
    lookup = dereference(schema, undefined, BASE);
  } catch (e) {
    problems.push(e instanceof Error ? e.message : String(e));
    return none;
  }
  for (const [s, at] of refs) {
    if (lookup[s.__absolute_ref__ ?? ""] === undefined) {
      bad(at, `${JSON.stringify(s.$ref)} names no schema in this file`);
    }
  }
  return { schema, draft, lookup, problems };
}

const prepared = new WeakMap<object, Compiled>();

function compiled(schema: object): Compiled {
  let c = prepared.get(schema);
  if (!c) {
    c = prepare(schema);
    prepared.set(schema, c);
  }
  return c;
}

/** Why a schema cannot be used, each with its place in it; empty when it can. */
export function schemaProblems(schema: object): string[] {
  return [...compiled(schema).problems];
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
    if (key === "$ref") node = c.lookup[node.__absolute_ref__];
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
      return [`must be >= ${s}`];
    case "maximum":
      return [`must be <= ${s}`];
    case "exclusiveMinimum":
      return [`must be > ${s}`];
    case "exclusiveMaximum":
      return [`must be < ${s}`];
    case "multipleOf":
      return [`must be multiple of ${s}`];
    case "minLength":
      return [`must NOT have fewer than ${s} characters`];
    case "maxLength":
      return [`must NOT have more than ${s} characters`];
    case "minItems":
      return [`must NOT have fewer than ${s} items`];
    case "maxItems":
      return [`must NOT have more than ${s} items`];
    case "minProperties":
      return [`must NOT have fewer than ${s} properties`];
    case "maxProperties":
      return [`must NOT have more than ${s} properties`];
    case "pattern":
      return [`must match pattern "${s}"`];
    case "uniqueItems":
      return duplicates(value as unknown[], schema.items);
    case "contains":
    case "minContains":
    case "maxContains": {
      const max = schema.maxContains === undefined ? "" : ` and no more than ${schema.maxContains}`;
      return [`must contain at least ${schema.minContains ?? 1}${max} valid item(s)`];
    }
    case "propertyNames":
      return ["property name must be valid"];
    case "not":
      return ["must NOT be valid"];
    case "anyOf":
      return ["must match a schema in anyOf"];
    case "oneOf":
      return ["must match exactly one schema in oneOf"];
    default:
      return [`does not match ${keyword}`];
  }
}

interface Finding {
  keyword: string;
  path: string[];
  message: string;
}

/** What the interpreter reported, in this module's words. */
function findings(c: Compiled, value: unknown, units: OutputUnit[]): Finding[] {
  const out: Finding[] = [];
  units.forEach((u, i) => {
    const path = tokens(u.instanceLocation);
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
          say("must NOT have unevaluated properties");
          return;
        case "items":
        case "additionalItems": {
          const { node } = holder(c, before.keywordLocation);
          const tuple = before.keyword === "items" ? node.prefixItems : node.items;
          if (!Array.isArray(tuple)) break;
          say(`must NOT have more than ${tuple.length} items`);
          return;
        }
        case "propertyNames":
          say("boolean schema is false");
          return;
      }
      say("boolean schema is false", path);
      return;
    }
    if (CONTAINERS.has(u.keyword)) return;
    const { node, inName } = holder(c, u.keywordLocation);
    const at = inName ? path.slice(0, -1) : path;
    if (u.keyword === "if") {
      out.push({
        keyword: "if",
        path: at,
        message: `must match "${u.error.includes('"then"') ? "then" : "else"}" schema`,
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
 * Checks `value` against a JSON Schema (draft 2020-12, or draft-07 when it says so). Each issue
 * carries the pointer of the value it is about, prefixed with `base`. A schema that cannot be
 * used gives one warning: `value` was not checked.
 */
export function checkSchema(
  schema: object,
  value: unknown,
  base = "",
  code: IssueCode = "schema",
): Issue[] {
  const c = compiled(schema);
  if (c.problems.length) {
    const message = `could not check this schema: ${c.problems.join("; ")}`;
    return [{ code, severity: "warning", message, pointer: base }];
  }
  let all: Finding[];
  try {
    const result = validate(value, c.schema, c.draft, c.lookup, false);
    if (result.valid) return [];
    all = findings(c, value, result.errors);
    if (!all.length) all = [{ keyword: "", path: [], message: "does not match the schema" }];
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    const message = `could not be checked against its schema: ${why}`;
    return [{ code, severity: "error", message, pointer: base }];
  }
  const specific = all.filter((f) => !WRAPPERS.has(f.keyword));
  const seen = new Set<string>();
  const issues: Issue[] = [];
  for (const f of specific.length ? specific : all) {
    const pointer = base + f.path.map((t) => `/${encodeToken(t)}`).join("");
    const key = `${pointer}\u0000${f.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ code, severity: "error", message: f.message, pointer });
  }
  return issues;
}
