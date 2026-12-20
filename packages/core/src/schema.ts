import { Ajv2020, type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import type { Issue, IssueCode } from "./model.ts";

const ajv = new Ajv2020({ allErrors: true, strict: false });
const compiled = new WeakMap<object, ValidateFunction>();

function compile(schema: object): ValidateFunction {
  let fn = compiled.get(schema);
  if (!fn) {
    fn = ajv.compile(schema);
    compiled.set(schema, fn);
  }
  return fn;
}

/** Errors that only say a sub-schema failed; the sub-schema's own errors say why. */
const WRAPPERS = new Set(["if", "allOf", "anyOf", "oneOf", "then", "else"]);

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
    default:
      return e.message ?? e.keyword;
  }
}

/**
 * Checks `value` against a JSON Schema (draft 2020-12). Each issue carries the pointer of the
 * value it is about, prefixed with `base`.
 */
export function checkSchema(
  schema: object,
  value: unknown,
  base = "",
  code: IssueCode = "schema",
): Issue[] {
  const fn = compile(schema);
  if (fn(value)) return [];
  const seen = new Set<string>();
  const issues: Issue[] = [];
  const all = fn.errors ?? [];
  const specific = all.filter((e) => !WRAPPERS.has(e.keyword));
  for (const e of specific.length ? specific : all) {
    const pointer = base + e.instancePath;
    const msg = message(e);
    const key = `${pointer}\u0000${msg}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push({ code, severity: "error", message: msg, pointer });
  }
  return issues;
}
