import { describe, expect, it } from "vitest";
import { checkSchema, schemaProblems } from "../src/index.ts";
import { TYPE_SCHEMAS } from "../src/type-schemas.ts";
import { ajvIssues, mutations, ODD_VALUES, sorted } from "./ajv-reference.ts";

const DRAFT_7 = "http://json-schema.org/draft-07/schema#";

const same = (schema: object, value: unknown) =>
  expect(sorted(checkSchema(schema, value)), JSON.stringify({ schema, value })).toEqual(
    sorted(ajvIssues(schema, value)),
  );

/** One schema per keyword, each with a value it accepts. */
const CASES: [name: string, schema: object, good: unknown][] = [
  ["type list", { type: ["string", "null"] }, "x"],
  ["integer", { type: "integer" }, 2],
  ["const", { const: { a: [1] } }, { a: [1] }],
  ["enum", { enum: ["a", 1, null, { b: 1 }] }, "a"],
  ["type with enum", { type: "string", enum: ["a"] }, "a"],
  ["bounds", { minimum: 0, maximum: 1 }, 0],
  ["exclusive bounds", { exclusiveMinimum: 0, exclusiveMaximum: 1.5 }, 1],
  ["multipleOf", { multipleOf: 2 }, 4],
  ["string length", { minLength: 1, maxLength: 2 }, "ab"],
  ["pattern", { pattern: "^[a-z]+$" }, "abc"],
  ["array length", { minItems: 1, maxItems: 1 }, ["a"]],
  ["unique scalars", { items: { type: "string" }, uniqueItems: true }, ["a", "b", "c"]],
  ["unique values", { uniqueItems: true }, [{ a: 1 }, [1], "x"]],
  ["object size", { minProperties: 1, maxProperties: 1 }, { a: 1 }],
  ["propertyNames", { propertyNames: { pattern: "^[a-z]+$", maxLength: 3 } }, { abc: 1 }],
  ["patternProperties", { patternProperties: { "^x/": { type: "string" } } }, { "x/1": "a" }],
  [
    "unknown fields",
    { properties: { "a/b~c": { type: "integer" } }, additionalProperties: false },
    { "a/b~c": 1 },
  ],
  ["other fields", { additionalProperties: { type: "integer" } }, { a: 1 }],
  ["a forbidden field", { properties: { a: false } }, { b: 1 }],
  ["required", { required: ["a", "b"] }, { a: 1, b: 2 }],
  ["dependentRequired", { dependentRequired: { a: ["b", "c"] } }, { a: 1, b: 1, c: 1 }],
  ["dependentSchemas", { dependentSchemas: { a: { required: ["b"] } } }, { a: 1, b: 1 }],
  ["tuple", { prefixItems: [{ type: "string" }], items: false }, ["a"]],
  ["tuple and rest", { prefixItems: [{ type: "string" }], items: { type: "integer" } }, ["a", 1]],
  ["not", { not: { type: "string" } }, 1],
  ["allOf", { allOf: [{ type: "object" }, { required: ["a"] }] }, { a: 1 }],
  ["anyOf", { anyOf: [{ type: "string" }, { type: "integer", minimum: 1 }] }, 2],
  ["oneOf", { oneOf: [{ type: "number" }, { minimum: 1 }] }, 0],
  [
    "if",
    {
      if: { properties: { k: { const: 1 } }, required: ["k"] },
      // biome-ignore lint/suspicious/noThenProperty: a JSON Schema keyword
      then: { required: ["a"] },
      else: { required: ["b"] },
    },
    { k: 1, a: 1 },
  ],
  [
    "refs",
    {
      $id: "https://example.test/tree.json",
      type: "object",
      additionalProperties: false,
      properties: {
        name: { $ref: "#/$defs/na~1me" },
        kids: { type: "array", items: { $ref: "#" } },
      },
      $defs: { "na/me": { type: "string", minLength: 1 } },
    },
    { name: "a", kids: [{ name: "b", kids: [] }] },
  ],
  [
    "a ref with more beside it",
    { $ref: "#/$defs/s", minLength: 2, $defs: { s: { type: "string" } } },
    "ab",
  ],
  ["an annotation", { type: "string", title: "t", "x-note": { type: 7 } }, "x"],
  ["no more items", { prefixItems: [{ type: "string" }], unevaluatedItems: false }, ["a"]],
  ["no items at all", { unevaluatedItems: false }, []],
  ["other items", { prefixItems: [true], unevaluatedItems: { type: "integer" } }, ["a", 1]],
  [
    "items evaluated elsewhere",
    { allOf: [{ prefixItems: [true, true] }], unevaluatedItems: false },
    ["a", 1],
  ],
  [
    "fields evaluated elsewhere",
    { allOf: [{ properties: { a: true } }], unevaluatedProperties: false },
    { a: 1 },
  ],
  ["multipleOf a fraction that is exact", { multipleOf: 0.25 }, 0.75],
];

describe("checkSchema reports what Ajv reported", () => {
  it.each(CASES)("%s", (_name, schema, good) => {
    expect(schemaProblems(schema)).toEqual([]);
    expect(checkSchema(schema, good)).toEqual([]);
    same(schema, good);
    for (const v of ODD_VALUES) same(schema, v);
    for (const v of mutations(good)) same(schema, v);
  });

  it.each(Object.entries(TYPE_SCHEMAS))("a %s parameter's default", (_type, schema) => {
    for (const v of ODD_VALUES) same(schema, v);
  });

  it("draft-07, as Ajv's draft-07 does", () => {
    const schema = {
      $schema: DRAFT_7,
      type: "object",
      required: ["list"],
      additionalProperties: false,
      properties: {
        list: { type: "array", items: [{ type: "string" }], additionalItems: false },
        // In draft-07 whatever stands beside a $ref is ignored.
        name: { $ref: "#/definitions/name" },
      },
      dependencies: { name: ["list", "x"], list: { minProperties: 1 } },
      definitions: { name: { type: "string", minLength: 1 } },
    };
    expect(schemaProblems(schema)).toEqual([]);
    for (const v of mutations({ list: ["a"], name: "b" })) same(schema, v);
  });

  it("puts the base before each pointer and gives the code asked for", () => {
    const schema = { properties: { "a b/c": { type: "string" } } };
    expect(checkSchema(schema, { "a b/c": 1 }, "/params", "bad-params")).toEqual([
      {
        code: "bad-params",
        severity: "error",
        message: "must be string",
        pointer: "/params/a b~1c",
      },
    ]);
  });

  it("does not change the schema it reads", () => {
    const schema = Object.freeze({ $ref: "#/$defs/a", $defs: Object.freeze({ a: {} }) });
    expect(checkSchema(schema, 1)).toEqual([]);
    expect(Object.getOwnPropertyNames(schema)).toEqual(["$ref", "$defs"]);
  });
});

describe("a schema that cannot be used", () => {
  const bad: [object, string][] = [
    [{ type: "strnig" }, "/type"],
    [{ properties: { a: { minLength: "1" } } }, "/properties/a/minLength"],
    [{ properties: { a: { pattern: "(" } } }, "/properties/a/pattern"],
    [{ patternProperties: { "(": {} } }, "/patternProperties"],
    [{ items: { $ref: "#/$defs/none" } }, "/items/$ref"],
    [{ $ref: "https://example.test/other.json" }, "/$ref"],
    [{ required: "a" }, "/required"],
    [{ required: [1] }, "/required"],
    [{ allOf: [] }, "/allOf"],
    [{ allOf: [1] }, "/allOf/0"],
    [{ additionalProperties: "no" }, "/additionalProperties"],
    [{ enum: "a" }, "/enum"],
    [{ $dynamicRef: "#x" }, "/$dynamicRef"],
    [{ $schema: "https://example.test/my-draft" }, "/$schema"],
    [{ $schema: 7 }, "/$schema"],
    [[], ""],
  ];

  it.each(bad)("%j is refused, naming the place", (schema, where) => {
    const problems = schemaProblems(schema);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(where || "a JSON Schema is an object");
  });

  it("says it did not check, rather than passing the value", () => {
    const issues = checkSchema({ type: "strnig" }, 1, "/params");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "schema", severity: "error", pointer: "/params" });
    expect(issues[0]?.message).toContain("could not be checked, as the rules for it are wrong");
  });
});

// Where the interpreter differs from Ajv on purpose. Each is stated in docs/DESIGN.md.
describe("differences from Ajv that are kept", () => {
  const both = (schema: object, value: unknown) => [
    checkSchema(schema, value).map((i) => `${i.pointer} ${i.message}`),
    ajvIssues(schema, value).map((i) => `${i.pointer} ${i.message}`),
  ];

  it("multipleOf is decimal, not floating point", () => {
    expect(both({ multipleOf: 0.1 }, 0.3)).toEqual([[], [" must be multiple of 0.1"]]);
    expect(both({ multipleOf: 0.01 }, 19.99)).toEqual([[], [" must be multiple of 0.01"]]);
    expect(both({ multipleOf: 0.1 }, 0.35)[0]).toEqual([" must be multiple of 0.1"]);
  });

  it("in draft-07 what stands beside a $ref is ignored, as that draft says", () => {
    const schema = {
      $schema: DRAFT_7,
      $ref: "#/definitions/s",
      minLength: 2,
      definitions: { s: { type: "string" } },
    };
    expect(both(schema, "a")).toEqual([[], [" must have at least 2 characters"]]);
    expect(both(schema, 1)).toEqual([[" must be string"], [" must be string"]]);
  });

  it("unevaluatedItems counts only the items contains matched", () => {
    const schema = { contains: { type: "string" }, unevaluatedItems: false };
    expect(both(schema, ["a"])).toEqual([[], []]);
    expect(both(schema, ["a", 1])).toEqual([[" must have at most 1 items"], []]);
  });
});
