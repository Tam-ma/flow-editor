// Lite's schema is draft-07, written by schemars from the Rust types. The interpreter reads it as
// it is, and gives the issues Ajv gave.
import { checkSchema, readSchema, schemaProblems } from "@flow-editor/core";
import { describe, expect, it, vi } from "vitest";
import { ajvIssues, mutations, sorted } from "../../core/test/ajv-reference.ts";
import { liteCatalog, pinnedContract, validatePack } from "../src/index.ts";
import { pack, packText } from "./helpers.ts";

vi.setConfig({ testTimeout: 30_000 });

describe("the pinned Lite schema", () => {
  it("loads with no contract error, number formats and all", () => {
    const text = JSON.stringify(pinnedContract.schema);
    for (const format of ["float", "uint8", "uint16", "uint64"]) {
      expect(text).toContain(`"format":"${format}"`);
    }
    expect(readSchema(text)).toEqual({ schema: pinnedContract.schema });
    const { actions, lite } = liteCatalog();
    for (const a of [...actions, ...lite.calls]) expect(schemaProblems(a.inputs), a.id).toEqual([]);
  });

  it("takes every sample pack, and names a field it does not know", () => {
    for (const text of Object.values(packText)) {
      expect(checkSchema(pinnedContract.schema, JSON.parse(text))).toEqual([]);
    }
    const bad = { ...pack("1.1.1"), surprise: true };
    expect(checkSchema(pinnedContract.schema, bad).map((i) => i.message)).toEqual([
      'unknown field "surprise"',
    ]);
  });

  it("gives Ajv's issues for every pack one change away from a sample pack", () => {
    const whole = pack("1.1.1");
    const small = { ...whole, workflows: whole.workflows.slice(0, 1) };
    small.workflows[0]!.stages = small.workflows[0]!.stages.slice(0, 3);
    let count = 0;
    for (const changed of mutations(small)) {
      const got = JSON.stringify(sorted(checkSchema(pinnedContract.schema, changed)));
      const want = JSON.stringify(sorted(ajvIssues(pinnedContract.schema, changed)));
      if (got !== want)
        expect(JSON.parse(got), JSON.stringify(changed).slice(0, 900)).toEqual(JSON.parse(want));
      count++;
    }
    expect(count).toBeGreaterThan(500);
  });

  it("checks its integer formats as ranges, which Ajv passed over", () => {
    const p = pack("1.1.1");
    p.workflows[0]!.stages[0]!.max_retries = 300;
    const messages = checkSchema(pinnedContract.schema, p).map((i) => i.message);
    expect(messages).toEqual(["must be <= 255"]);
  });
});

describe("a checkout's schema that cannot be used", () => {
  it("is an error on the pack, which was not checked", () => {
    const catalog = liteCatalog({ ...pinnedContract, schema: { $ref: "#/definitions/None" } });
    const issues = validatePack(packText["1.1.1"], { catalog });
    expect(issues).toContainEqual(
      expect.objectContaining({
        code: "schema",
        severity: "error",
        message: expect.stringContaining("could not be checked, as the rules for it are wrong"),
      }),
    );
  });
});
