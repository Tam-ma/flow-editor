import { describe, expect, it } from "vitest";
import { checkSchema, isPrecompiled, registerPrecompiled, schemaKey } from "../src/index.ts";
import { TYPE_SCHEMAS } from "../src/type-schemas.ts";

describe("precompiled validators", () => {
  it("keys a schema by its content, whatever the key order", () => {
    expect(schemaKey({ type: "string", minLength: 1 })).toBe(
      schemaKey({ minLength: 1, type: "string" }),
    );
    expect(schemaKey({ type: "string" })).not.toBe(schemaKey({ type: "integer" }));
  });

  it("checks with a registered validator instead of compiling one", () => {
    const schema = { type: "object", title: "registered in a test" };
    const fake = Object.assign(() => false, {
      errors: [{ keyword: "x", instancePath: "/a", message: "from the precompiled one" }],
    });
    registerPrecompiled([[schemaKey(schema), fake]]);
    expect(isPrecompiled({ ...schema })).toBe(true);
    expect(checkSchema(schema, {}, "/base")).toEqual([
      {
        code: "schema",
        severity: "error",
        message: "from the precompiled one",
        pointer: "/base/a",
      },
    ]);
  });

  it("has every parameter type's schema precompiled", () => {
    for (const schema of Object.values(TYPE_SCHEMAS)) expect(isPrecompiled(schema)).toBe(true);
  });

  it("still compiles a schema it has not seen (Node, the CLI)", () => {
    const schema = { type: "integer", minimum: 3, title: "not precompiled" };
    expect(isPrecompiled(schema)).toBe(false);
    expect(checkSchema(schema, 2)).toHaveLength(1);
    expect(checkSchema(schema, 4)).toEqual([]);
  });
});
