import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  floorOf,
  LITE_CATALOG_PATH,
  LITE_SCHEMA_PATH,
  type LiteCatalogFile,
  liteCatalog,
  pinnedContract,
  validatePack,
} from "../src/index.ts";
import { readLiteContract } from "../src/node.ts";
import { packText } from "./helpers.ts";

function checkout(catalog: unknown, schema: unknown = pinnedContract.schema): string {
  const root = mkdtempSync(join(tmpdir(), "fe-lite-"));
  for (const [rel, body] of [
    [LITE_SCHEMA_PATH, schema],
    [LITE_CATALOG_PATH, catalog],
  ] as const) {
    const file = join(root, ...rel.split("/"));
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  }
  return root;
}

/** A catalog whose engine is 1, though it lists engine-2 features (changelogs). */
function engine1(): LiteCatalogFile {
  const c = structuredClone(pinnedContract.catalog);
  c.engine.current = 1;
  return c;
}

describe("the Lite contract", () => {
  it("names a floor by the last part of its path, without its selector", () => {
    expect(floorOf({ path: "workflows[].stages[].max_retries", max: 10 }).param).toBe(
      "max_retries",
    );
    expect(floorOf({ path: "stages[kind=fanout].spawn", max_items: 8 }).param).toBe("spawn");
    expect(floorOf({ path: "x" }).param).toBe("x");
    // A long run of brackets is read in linear time.
    const t = Date.now();
    expect(floorOf({ path: "[".repeat(100_000) }).param).toBe("[".repeat(100_000));
    expect(Date.now() - t).toBeLessThan(500);
  });

  it("is pinned to a tamma-brain commit, as a test fixture", () => {
    expect(pinnedContract.origin).toBe("stub");
    expect(pinnedContract.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it("is read from a tamma-brain checkout", () => {
    const contract = readLiteContract(checkout(pinnedContract.catalog));
    expect(contract.origin).toBe("exported");
    expect(contract.catalog).toEqual(pinnedContract.catalog);
    expect(liteCatalog(contract).origin).toBe("exported");
  });

  it("says which file is missing or unreadable", () => {
    const root = mkdtempSync(join(tmpdir(), "fe-lite-"));
    expect(() => readLiteContract(root)).toThrow(/lite-pack\.schema\.json/);
    const bad = checkout("not a catalog");
    expect(() => readLiteContract(bad)).toThrow(/lite-catalog\.json/);
  });

  it("follows the checkout's catalog: a feature newer than its engine is refused", () => {
    const catalog = liteCatalog({ ...pinnedContract, catalog: engine1() });
    expect(catalog.engine?.current).toBe(1);
    expect(validatePack(packText["1.1.0"], { catalog })).toEqual([]);
    const issues = validatePack(packText["1.1.1"], { catalog });
    expect(issues.map((i) => [i.code, i.pointer])).toEqual([
      ["needs-newer-engine", "/workflows/0/changelog"],
    ]);
  });

  it("holds a workflow to its declared engine once the schema lets it declare one", () => {
    const schema = structuredClone(pinnedContract.schema) as {
      definitions: { WorkflowDef: { properties: Record<string, unknown> } };
    };
    schema.definitions.WorkflowDef.properties.requires = { type: "object" };
    const catalog = liteCatalog({ ...pinnedContract, schema });
    expect(catalog.engine?.baseline).toBe(1);
    const issues = validatePack(packText["1.1.1"], { catalog });
    expect(issues.map((i) => [i.code, i.pointer])).toEqual([
      ["engine-too-low", "/workflows/0/requires/engine"],
    ]);
    const declared = packText["1.1.1"].replace(
      '"workflow_id": "issue-to-pr",',
      '"workflow_id": "issue-to-pr",\n      "requires": { "engine": ">=2" },',
    );
    expect(validatePack(declared, { catalog })).toEqual([]);
  });

  it("uses the catalog's bounds, so a new bound in the checkout is checked", () => {
    const c = structuredClone(pinnedContract.catalog);
    for (const f of c.floors) if (f.path === "workflows[].stages[].max_retries") f.max = 1;
    const catalog = liteCatalog({ ...pinnedContract, catalog: c });
    const issues = validatePack(packText["1.1.1"], { catalog });
    expect(issues.map((i) => i.code)).toContain("loosened-floor");
  });
});
