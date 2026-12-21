import { Ajv, type ErrorObject } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { Issue } from "../src/index.ts";

// What `checkSchema` gave while it ran on Ajv: the reference its interpreter is held to. Ajv
// compiles schemas to code, which the app's CSP forbids, so only tests use it.
const WRAPPERS = new Set(["if", "allOf", "anyOf", "oneOf", "then", "else"]);

const v2020 = new Ajv2020({ allErrors: true, strict: false, logger: false });
const v7 = new Ajv({ allErrors: true, strict: false, logger: false });

function message(e: ErrorObject): string {
  const p = e.params as Record<string, unknown>;
  switch (e.keyword) {
    case "additionalProperties":
      return `unknown field "${String(p.additionalProperty)}"`;
    case "required":
      return `missing field "${String(p.missingProperty)}"`;
    case "enum":
      return `must be one of ${(p.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(", ")}`;
    case "const":
      return `must be ${JSON.stringify(p.allowedValue)}`;
    case "anyOf":
      return "has none of the shapes allowed here";
    case "oneOf":
      return "has none of the shapes allowed here, or more than one";
    case "pattern":
      return `does not have the form ${p.pattern}`;
    case "format":
      return `must be a valid ${p.format}`;
    case "minLength":
      return `must have at least ${p.limit} characters`;
    case "maxLength":
      return `must have at most ${p.limit} characters`;
    case "minItems":
      return `must have at least ${p.limit} items`;
    case "maxItems":
    case "items":
    case "additionalItems":
    case "unevaluatedItems":
      return p.limit === undefined && p.len === undefined
        ? (e.message ?? e.keyword)
        : `must have at most ${p.limit ?? p.len} items`;
    case "minProperties":
      return `must have at least ${p.limit} fields`;
    case "maxProperties":
      return `must have at most ${p.limit} fields`;
    case "propertyNames":
      return "has a field whose name is not allowed";
    case "not":
      return "has a shape that is ruled out here";
    case "unevaluatedProperties":
      return "has a field that is not known here";
    case "false schema":
      return "is not allowed here";
    case "if":
      return "does not go with the other fields here";
    default:
      return e.message ?? e.keyword;
  }
}

export function ajvIssues(schema: object, value: unknown, base = ""): Issue[] {
  const draft7 = String((schema as { $schema?: unknown }).$schema).includes("draft-07");
  const fn = (draft7 ? v7 : v2020).compile(schema);
  if (fn(value)) return [];
  const all = fn.errors ?? [];
  const specific = all.filter((e) => !WRAPPERS.has(e.keyword));
  const seen = new Set<string>();
  const issues: Issue[] = [];
  for (const e of specific.length ? specific : all) {
    const issue: Issue = {
      code: "schema",
      severity: "error",
      message: message(e),
      pointer: base + e.instancePath,
    };
    const key = JSON.stringify(issue);
    if (!seen.has(key)) issues.push(issue);
    seen.add(key);
  }
  return issues;
}

/** Issues in one order, for comparing two lists that may report in different orders. */
export const sorted = (issues: Issue[]): Issue[] =>
  [...issues].sort((a, b) => {
    const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
    return x < y ? -1 : x > y ? 1 : 0;
  });

/** Values of every JSON type, to put where they do not belong. */
export const ODD_VALUES: readonly unknown[] = [
  null,
  true,
  -1,
  0,
  1.5,
  "",
  "x y",
  "end",
  [],
  [1, 1],
  ["a", "b", "a"],
  {},
  { "odd/key~ #%": { a: 1 } },
];

/** Every document one change away from `doc`: a value replaced or dropped, a field or item added. */
export function* mutations(doc: unknown): Generator<unknown> {
  const paths: (string | number)[][] = [[]];
  const walk = (v: unknown, path: (string | number)[]) => {
    if (!v || typeof v !== "object") return;
    for (const key of Object.keys(v)) {
      const at = [...path, Array.isArray(v) ? Number(key) : key];
      paths.push(at);
      walk((v as Record<string, unknown>)[key], at);
    }
  };
  walk(doc, []);
  const changed = (
    path: (string | number)[],
    // biome-ignore lint/suspicious/noExplicitAny: any JSON document
    change: (parent: any, key: string | number) => void,
  ) => {
    const holder = { root: structuredClone(doc) };
    const full = ["root", ...path];
    // biome-ignore lint/suspicious/noExplicitAny: any JSON document
    let parent: any = holder;
    for (const key of full.slice(0, -1)) parent = parent[key];
    change(parent, full.at(-1)!);
    return holder.root;
  };
  for (const path of paths) {
    for (const odd of ODD_VALUES) {
      yield changed(path, (p, k) => {
        p[k] = structuredClone(odd);
      });
    }
    if (path.length) {
      yield changed(path, (p, k) => {
        if (Array.isArray(p)) p.splice(Number(k), 1);
        else delete p[k];
      });
    }
    yield changed(path, (p, k) => {
      const v = p[k];
      if (Array.isArray(v)) v.push(structuredClone(v[0] ?? null));
      else if (v && typeof v === "object") v["new/field~ é%20#"] = 1;
    });
  }
}
