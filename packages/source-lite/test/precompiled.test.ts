import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkSchema, isPrecompiled } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { renderLite } from "../../core/scripts/gen-validators.ts";
import { liteCatalog, pinnedContract } from "../src/index.ts";
import { packText } from "./helpers.ts";

const file = (rel: string) =>
  readFileSync(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)), "utf8");

// The app's CSP forbids compiling code at run time, so the pinned Lite schema is compiled ahead
// of time by scripts/gen-validators.ts (`pnpm gen:validators`), like Desktop's.
describe("precompiled Lite validators", () => {
  it("has the pinned pack schema and every stage kind's inputs precompiled", () => {
    expect(isPrecompiled(pinnedContract.schema)).toBe(true);
    for (const a of liteCatalog(pinnedContract).actions) {
      expect(isPrecompiled(a.inputs as object), a.id).toBe(true);
    }
  });

  it("checks a pack with the precompiled draft-07 validator", () => {
    const doc = JSON.parse(packText["1.1.1"]) as Record<string, unknown>;
    expect(checkSchema(pinnedContract.schema, doc)).toEqual([]);
    const bad = { ...doc, surprise: true };
    expect(checkSchema(pinnedContract.schema, bad).map((i) => i.message)).toContain(
      'unknown field "surprise"',
    );
  });

  it("keeps the generated file up to date with the schema", () => {
    expect(file("packages/source-lite/src/generated/validators.ts")).toBe(renderLite());
  });
});
