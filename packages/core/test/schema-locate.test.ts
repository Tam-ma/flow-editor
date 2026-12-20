import { describe, expect, it } from "vitest";
import { checkSchema, locate } from "../src/index.ts";

const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: { type: "string" }, n: { type: "integer", minimum: 1 } },
};

describe("checkSchema", () => {
  it("returns nothing for a valid document", () => {
    expect(checkSchema(schema, { id: "x", n: 2 })).toEqual([]);
  });

  it("returns one schema issue per problem, with a pointer", () => {
    const issues = checkSchema(schema, { n: 0, extra: true });
    expect(issues.every((i) => i.code === "schema" && i.severity === "error")).toBe(true);
    const pointers = issues.map((i) => i.pointer).sort();
    expect(pointers).toEqual(["", "", "/n"]);
    expect(issues.map((i) => i.message).join(" ")).toContain("extra");
  });
});

describe("locate", () => {
  const text = '{\n  "id": "x",\n  "stages": [\n    { "a": 1 },\n    { "b": 2 }\n  ]\n}\n';
  it("finds the line and column of a pointer", () => {
    expect(locate(text, "/stages/1/b")).toEqual({ line: 5, column: 12 });
    expect(locate(text, "/id")).toEqual({ line: 2, column: 9 });
  });
  it("falls back to the nearest existing parent", () => {
    expect(locate(text, "/stages/1/zzz")).toEqual({ line: 5, column: 5 });
    expect(locate(text, "")).toEqual({ line: 1, column: 1 });
  });
  it("handles Windows line endings", () => {
    expect(locate(text.replaceAll("\n", "\r\n"), "/id")).toEqual({ line: 2, column: 9 });
  });
});
