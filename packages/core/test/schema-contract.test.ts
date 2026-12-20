// What a schema read from a checkout may hold: what its draft's metaschema allows, and nothing
// the check would pass over in silence.
import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import { checkSchema, readSchema, schemaProblems } from "../src/index.ts";
import { mutations } from "./ajv-reference.ts";

const DRAFT_7 = "http://json-schema.org/draft-07/schema#";
const DRAFT_2020 = "https://json-schema.org/draft/2020-12/schema";

const ajv = {
  [DRAFT_7]: new Ajv({ strict: false, logger: false }),
  [DRAFT_2020]: new Ajv2020({ strict: false, logger: false }),
};

/** A schema using every keyword of its draft. */
const FULL: Record<string, object> = {
  [DRAFT_7]: {
    $schema: DRAFT_7,
    $id: "https://example.test/a.json",
    $comment: "c",
    title: "t",
    description: "d",
    default: {},
    examples: [1],
    readOnly: true,
    type: ["object", "array"],
    required: ["a"],
    minProperties: 0,
    maxProperties: 9,
    properties: {
      a: { type: "string", minLength: 1, maxLength: 3, pattern: "^a", format: "date" },
      b: { multipleOf: 2, minimum: 0, maximum: 9, exclusiveMinimum: -1, exclusiveMaximum: 10 },
      c: { $ref: "#/definitions/d" },
    },
    patternProperties: { "^x": { const: 1 } },
    additionalProperties: { enum: [1, "a"] },
    propertyNames: { not: { const: "z" } },
    dependencies: { a: ["b"], b: { type: "object" } },
    items: [{ type: "integer" }],
    additionalItems: false,
    contains: true,
    minItems: 0,
    maxItems: 4,
    uniqueItems: true,
    if: { type: "array" },
    // biome-ignore lint/suspicious/noThenProperty: a JSON Schema keyword
    then: { allOf: [true] },
    else: { anyOf: [{ oneOf: [true] }] },
    definitions: { d: { items: { type: "null" } } },
  },
  [DRAFT_2020]: {
    $schema: DRAFT_2020,
    $id: "https://example.test/a.json",
    $anchor: "root",
    $comment: "c",
    title: "t",
    description: "d",
    default: {},
    examples: [1],
    deprecated: false,
    writeOnly: true,
    type: ["object", "array"],
    required: ["a"],
    dependentRequired: { a: ["b"] },
    dependentSchemas: { b: { type: "object" } },
    properties: {
      a: { type: "string", minLength: 1, pattern: "^a", format: "date" },
      c: { $ref: "#/$defs/d" },
    },
    patternProperties: { "^x": { const: 1 } },
    unevaluatedProperties: { enum: [1, "a"] },
    propertyNames: { not: { const: "z" } },
    prefixItems: [{ type: "integer" }],
    items: { multipleOf: 2 },
    contains: true,
    minContains: 0,
    maxContains: 4,
    unevaluatedItems: false,
    if: { type: "array" },
    // biome-ignore lint/suspicious/noThenProperty: a JSON Schema keyword
    then: { allOf: [true] },
    else: { anyOf: [{ oneOf: [true] }] },
    $defs: { d: { type: "null" } },
  },
};

/** Refusals the metaschema does not ask for, each on purpose. */
const STRICTER =
  /is not a keyword|is not a format|names no schema|must be a regular expression|is not a draft|Duplicate schema URI|Invalid URL|refers back to itself/;

describe("a schema is checked as its draft's metaschema does", () => {
  it.each(Object.entries(FULL))("%s", (draft, full) => {
    expect(schemaProblems(full)).toEqual([]);
    let refused = 0;
    for (const s of mutations(full)) {
      if (!s || typeof s !== "object" || (s as { $schema?: unknown }).$schema !== draft) continue;
      const problems = schemaProblems(s);
      const valid = ajv[draft as keyof typeof ajv].validateSchema(s as object);
      const what = JSON.stringify({ s, problems });
      if (!valid) {
        refused++;
        expect(problems, what).not.toEqual([]);
      } else
        expect(
          problems.filter((p) => !STRICTER.test(p)),
          what,
        ).toEqual([]);
    }
    expect(refused).toBeGreaterThan(200);
  });

  it("refuses what would check less than it says", () => {
    // In 2020-12 a list of `items` checks nothing: a missing stage_id passed.
    const v2 = { properties: { stages: { items: [{ required: ["stage_id"] }] } } };
    expect(schemaProblems(v2)).toEqual([expect.stringContaining("/properties/stages/items")]);
    for (const s of [
      { requierd: ["a"] },
      { $schema: DRAFT_7, dependentRequired: { a: ["b"] } },
      { $schema: DRAFT_7, prefixItems: [true] },
      { additionalItems: false },
      { nullable: true },
      { $dynamicAnchor: "a" },
      { required: ["a", "a"] },
      { toString: 1 },
      { properties: { a: { $schema: DRAFT_7, type: "string" } } },
    ]) {
      expect(schemaProblems(s), JSON.stringify(s)).toHaveLength(1);
    }
    expect(schemaProblems({ properties: { a: { requierd: [] } } })[0]).toBe(
      "/properties/a/requierd: this is not a keyword of JSON Schema 2020-12",
    );
  });

  it("takes annotations anywhere, whatever they hold", () => {
    const s = {
      title: "t",
      $comment: "c",
      "x-source": { $ref: 7, $id: {}, type: "nonsense" },
      properties: { a: { description: "d", default: { $ref: "#/none" }, examples: [{}] } },
    };
    expect(schemaProblems(s)).toEqual([]);
    expect(checkSchema(s, { a: 1 })).toEqual([]);
  });

  it("refuses a reference into an annotation, which nobody checked", () => {
    expect(schemaProblems({ $ref: "#/x-a/b", "x-a": { b: { type: 7 } } })).toHaveLength(1);
  });
});

describe("formats", () => {
  const CASES: [string, good: string, bad: string][] = [
    ["date", "2026-12-20", "2026-13-20"],
    ["time", "10:00:00Z", "25:00:00Z"],
    ["date-time", "2026-12-20T10:00:00Z", "2026-12-20"],
    ["duration", "P1D", "1 day"],
    ["email", "a@example.test", "not an email"],
    ["hostname", "example.test", "-a"],
    ["ipv4", "127.0.0.1", "256.0.0.1"],
    ["ipv6", "::1", "1"],
    ["uri", "https://example.test/a", "a"],
    ["uri-reference", "../a", "\\\\a"],
    ["uri-template", "/a/{b}", "/a/{b"],
    ["uuid", "123e4567-e89b-12d3-a456-426614174000", "1"],
    ["json-pointer", "/a", "a"],
    ["relative-json-pointer", "1/a", "/a"],
    ["regex", "^a$", "("],
  ];
  it.each(CASES)("%s is checked", (format, good, bad) => {
    const s = { format };
    expect(schemaProblems(s)).toEqual([]);
    expect(checkSchema(s, good)).toEqual([]);
    expect(checkSchema(s, 1)).toEqual([]);
    expect(checkSchema(s, bad).map((i) => i.message)).toEqual([`must match format "${format}"`]);
  });

  it("one that cannot be checked is refused, not dropped", () => {
    for (const format of ["nonsense", "uint32", "toString", "url"]) {
      expect(schemaProblems({ properties: { a: { format } } })).toEqual([
        `/properties/a/format: "${format}" is not a format this editor can check`,
      ]);
    }
  });
});

describe("references", () => {
  it.each([
    [{ $ref: "#" }, "/$ref"],
    [
      { $ref: "#/$defs/a", $defs: { a: { $ref: "#/$defs/b" }, b: { $ref: "#/$defs/a" } } },
      "/$defs",
    ],
    [{ properties: { a: { allOf: [{ anyOf: [{ $ref: "#/properties/a" }] }] } } }, "/properties/a"],
    [{ not: { $ref: "#" } }, "/not/$ref"],
    // biome-ignore lint/suspicious/noThenProperty: a JSON Schema keyword
    [{ if: true, then: { $ref: "#" } }, "/then/$ref"],
    [{ dependentSchemas: { a: { $ref: "#" } } }, "/dependentSchemas/a/$ref"],
    [{ $schema: DRAFT_7, dependencies: { a: { $ref: "#" } } }, "/dependencies/a/$ref"],
  ])("%j goes round without looking at any part of the value", (schema, where) => {
    const problems = schemaProblems(schema);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(where);
    expect(problems[0]).toContain("refers back to itself");
  });

  it("keeps recursion that goes into the value", () => {
    const tree = {
      properties: { kids: { items: { $ref: "#" } }, next: { anyOf: [{ $ref: "#" }, {}] } },
      additionalProperties: { $ref: "#" },
      propertyNames: { $ref: "#/$defs/n" },
      $defs: { n: { maxLength: 4 } },
    };
    expect(schemaProblems(tree)).toEqual([]);
    expect(checkSchema(tree, { kids: [{ toolong: 1 }] })).not.toEqual([]);
    // In draft-07 nothing beside a $ref counts, so this does not go round.
    const beside = {
      $schema: DRAFT_7,
      $ref: "#/definitions/a",
      allOf: [{ $ref: "#" }],
      definitions: { a: {} },
    };
    expect(schemaProblems(beside)).toEqual([]);
  });
});

describe("a schema that breaks its own reading", () => {
  it.each([
    '{"$schema": 7}',
    '{"$schema": {"toString": 1}}',
    '{"$schema": null}',
    '{"$id": 7}',
    '{"$id": "http://["}',
    '{"$ref": "http://["}',
    '{"properties": {"a": {"$id": "b"}, "c": {"$id": "b"}}}',
    '{"$ref": "#/%zz"}',
    '{"$defs": {"a": {"$anchor": "x"}, "b": {"$anchor": "x"}}, "$ref": "#x"}',
    `${'{"not":'.repeat(9000)}true${"}".repeat(9000)}`,
  ])("%.60s is a problem, never an exception", (text) => {
    expect(readSchema(text)).toEqual({ error: expect.any(String) });
  });

  it("names a few problems of many", () => {
    const s = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`k${i}`, 1]));
    const read = readSchema(JSON.stringify(s));
    expect("error" in read && read.error).toMatch(/and 37 more$/);
  });
});
