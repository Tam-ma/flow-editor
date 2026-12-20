import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkSchema, schemaProblems } from "@flow-editor/core";
import { describe, expect, it, vi } from "vitest";
import { ajvIssues, mutations, ODD_VALUES, sorted } from "../../core/test/ajv-reference.ts";
import { type DesktopDoc, desktopCatalog, desktopSchemas } from "../src/index.ts";

// Thousands of documents each: longer than the default on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

// The interpreter `checkSchema` runs on gives the issues Ajv gave: for every fixture, and for
// every document one change away from it, against both formats.
const root = fileURLToPath(new URL("../fixtures/flows", import.meta.url));
const fixtures = readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".json"))
  .map((f) => [f, JSON.parse(readFileSync(join(root, f), "utf8")) as DesktopDoc] as const);

function compare(schema: object, value: unknown): void {
  const [got, want] = [sorted(checkSchema(schema, value)), sorted(ajvIssues(schema, value))];
  // Compared as text first: thousands of documents, and a difference is rare.
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    expect(got, JSON.stringify(value).slice(0, 2000)).toEqual(want);
  }
}

describe("the bundled Desktop schemas", () => {
  it("can be used by the interpreter", () => {
    for (const s of Object.values(desktopSchemas)) expect(schemaProblems(s)).toEqual([]);
    for (const a of desktopCatalog.actions) expect(schemaProblems(a.inputs), a.id).toEqual([]);
  });

  it.each(fixtures)("%s, whole and malformed", (_file, doc) => {
    expect(checkSchema(doc.format === 2 ? desktopSchemas.v2 : desktopSchemas.v1, doc)).toEqual([]);
    let count = 0;
    for (const schema of Object.values(desktopSchemas)) {
      compare(schema, doc);
      for (const changed of mutations(doc)) {
        compare(schema, changed);
        count++;
      }
    }
    expect(count).toBeGreaterThan(500);
  });

  it("each action's inputs, whole and malformed", () => {
    for (const a of desktopCatalog.actions) {
      for (const v of ODD_VALUES) compare(a.inputs, v);
      for (const [, doc] of fixtures) {
        for (const s of doc.stages.filter((x) => x.action === a.id)) {
          compare(a.inputs, s.params);
          for (const changed of mutations(s.params)) compare(a.inputs, changed);
        }
      }
    }
  });
});
