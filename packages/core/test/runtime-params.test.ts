// A parameter without a default gets its value when the flow starts. What is wrong whatever that
// value is must still be reported.
import { describe, expect, it } from "vitest";
import { type ActionCatalog, checkParams, checkSchema, type FlowGraph } from "../src/index.ts";

const say = (schema: object, value: unknown, ...unknown: string[]) =>
  checkSchema(schema, value, "", "schema", unknown).map((i) => `${i.pointer} ${i.message}`);

describe("checkSchema with parts that are not known yet", () => {
  const depth = { type: "integer", minimum: 0 };

  it("says nothing about the part, and everything about its siblings", () => {
    const schema = {
      type: "object",
      required: ["depth", "roots"],
      additionalProperties: false,
      properties: { depth, roots: { type: "array", items: { type: "string" } } },
    };
    expect(say(schema, { depth: null, roots: ["a"] }, "/depth")).toEqual([]);
    expect(say(schema, { depth: null, roots: [1], more: 1 }, "/depth").sort()).toEqual([
      ' unknown field "more"',
      "/roots/0 must be string",
    ]);
    expect(say(schema, { depth: null }, "/depth")).toEqual([' missing field "roots"']);
    expect(say(schema, null, "")).toEqual([]);
  });

  it("takes a key with a slash or a tilde in it", () => {
    const schema = { properties: { "a/~b": depth, c: depth } };
    expect(say(schema, { "a/~b": null, c: null }, "/a~1~0b")).toEqual(["/c must be integer"]);
  });

  it("looks inside lists and references", () => {
    const schema = {
      properties: { list: { items: { $ref: "#/$defs/n" }, maxItems: 1 } },
      $defs: { n: depth },
    };
    expect(say(schema, { list: [null, "x"] }, "/list/0").sort()).toEqual([
      "/list must NOT have more than 1 items",
      "/list/1 must be integer",
    ]);
  });

  it("does not guess when the part decides between schemas", () => {
    const schema = {
      oneOf: [
        { properties: { kind: { const: "a" }, x: { type: "string" } }, required: ["kind"] },
        { properties: { kind: { const: "b" }, x: { type: "integer" } }, required: ["kind"] },
      ],
      properties: { y: { type: "boolean" } },
    };
    expect(say(schema, { kind: null, x: "s" }, "/kind")).toEqual([]);
    expect(say(schema, { kind: null, x: "s", y: 1 }, "/kind")).toEqual(["/y must be boolean"]);
    // A choice about another part is certain.
    const other = { properties: { a: depth, b: { anyOf: [{ type: "string" }, { const: 1 }] } } };
    expect(say(other, { a: null, b: 2 }, "/a").sort()).toEqual([
      "/b must be 1",
      "/b must be string",
    ]);
  });

  it("does not guess about a whole that holds the part", () => {
    expect(say({ uniqueItems: true }, [null, null], "/0")).toEqual([]);
    expect(say({ uniqueItems: true }, [null, null], "/0", "/1")).toEqual([]);
    expect(say({ enum: [[1]] }, [null], "/0")).toEqual([]);
    expect(say({ contains: depth }, [null], "/0")).toEqual([]);
    expect(say({ not: { items: { type: "null" } } }, [null], "/0")).toEqual([]);
    // Only the value of `a` is unknown, so `b` was certainly not looked at.
    const closed = { properties: { a: depth }, unevaluatedProperties: false };
    expect(say(closed, { a: null, b: 1 }, "/a")).toEqual([" must NOT have unevaluated properties"]);
    const parts = { allOf: [{ properties: { a: depth, b: true } }], unevaluatedProperties: false };
    expect(say(parts, { a: null, b: 1 }, "/a")).toEqual([]);
  });
});

describe("checkParams with a run-time parameter", () => {
  const catalog: ActionCatalog = {
    source: "desktop",
    origin: "stub",
    version: "1",
    flowFloors: [],
    actions: [
      {
        id: "find",
        title: "Find",
        level: 0,
        mutating: false,
        outcomes: ["found"],
        floors: [],
        inputs: {
          type: "object",
          required: ["depth", "roots"],
          additionalProperties: false,
          properties: { depth: { type: "integer" }, roots: { type: "array" } },
        },
      },
    ],
  };
  const graph = (params: Record<string, unknown>): FlowGraph => ({
    source: "desktop",
    id: "f",
    version: "1.0.0",
    title: "F",
    entry: "s",
    nodes: [{ id: "s", kind: "action", action: "find", params, pointer: "/stages/0" }],
    edges: [],
    limits: {},
    params: { depth: { type: "integer" } },
    triggers: [],
    triggerRules: {},
    expectedOutcomes: [],
    calls: [],
    stepsPointer: "/stages",
    features: [],
  });

  it("still checks the other parameters", () => {
    const at = { $param: "depth" };
    expect(checkParams(graph({ depth: at, roots: [] }), catalog)).toEqual([]);
    const found = checkParams(graph({ depth: at, roots: 7, more: 1 }), catalog);
    expect(found.map((i) => `${i.severity} ${i.pointer} ${i.message}`).sort()).toEqual([
      'error /stages/0/params step s: unknown field "more"',
      "error /stages/0/params/roots step s: must be array",
    ]);
  });
});
