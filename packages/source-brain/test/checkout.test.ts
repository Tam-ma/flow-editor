import { readFileSync } from "node:fs";
import type { ContractFile } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  BRAIN_CATALOG_PATH,
  BRAIN_CONTRACT_FILES,
  BRAIN_SCHEMA_PATH,
  brainCheckoutContract,
  brainInfo,
  createBrainAdapter,
} from "../src/index.ts";
import { build, checkoutDir } from "./helpers.ts";

const present = (name: string, text: string): ContractFile => ({ state: "present", name, text });
const read = (name: string) => present(name, readFileSync(`${checkoutDir}/${name}`, "utf8"));
const checkout = (...over: ContractFile[]): ContractFile[] =>
  BRAIN_CONTRACT_FILES.map((name) => over.find((f) => f.name === name) ?? read(name));

/** The sample schema, changed. */
// biome-ignore lint/suspicious/noExplicitAny: a schema as JSON
function schemaWith(change: (s: any) => void): string {
  const schema = JSON.parse(readFileSync(`${checkoutDir}/${BRAIN_SCHEMA_PATH}`, "utf8"));
  change(schema);
  return JSON.stringify(schema);
}

describe("Brain's contract, from the files the app's host read", () => {
  it("is the checkout's schema and catalog", () => {
    const c = brainCheckoutContract(checkout());
    expect(c.errors).toEqual([]);
    expect(c.ownCopies).toEqual([]);
    expect(c.catalog.origin).toBe("exported");
    expect(brainInfo(c.catalog).activities.has("Sample.PickActivity")).toBe(true);
    const { doc } = createBrainAdapter(c.catalog, c.errors).parse(build);
    const adapter = createBrainAdapter(c.catalog, c.errors);
    expect(adapter.validateSource(doc!, { catalog: c.catalog })).toEqual([]);
  });

  it("uses the bundled pair when one is missing, and says which and what that leaves out", () => {
    const none = brainCheckoutContract([]);
    expect(none.catalog.origin).toBe("stub");
    expect(none.ownCopies?.map((o) => o.file)).toEqual([BRAIN_SCHEMA_PATH, BRAIN_CATALOG_PATH]);
    expect(none.ownCopies?.[1]?.what).toContain("only the shared ones");
    const one = brainCheckoutContract(checkout({ state: "missing", name: BRAIN_CATALOG_PATH }));
    expect(one.catalog.origin).toBe("stub");
    // Both are in use; the one missing is marked.
    expect(one.ownCopies?.map((o) => [o.file, o.missing ?? false])).toEqual([
      [BRAIN_SCHEMA_PATH, false],
      [BRAIN_CATALOG_PATH, true],
    ]);
    expect(one.errors).toEqual([]);
  });

  it.each([
    [BRAIN_CATALOG_PATH, present(BRAIN_CATALOG_PATH, "{")],
    [BRAIN_CATALOG_PATH, present(BRAIN_CATALOG_PATH, "{}")],
    [BRAIN_CATALOG_PATH, { state: "unreadable", name: BRAIN_CATALOG_PATH, message: "no" } as const],
    [BRAIN_SCHEMA_PATH, present(BRAIN_SCHEMA_PATH, '{"minitems": 1}')],
    // A schema, and none of a flow: nothing would be wrong with any file.
    [BRAIN_SCHEMA_PATH, present(BRAIN_SCHEMA_PATH, "{}")],
    [BRAIN_SCHEMA_PATH, present(BRAIN_SCHEMA_PATH, '{"type":"object"}')],
    [
      BRAIN_SCHEMA_PATH,
      present(
        BRAIN_SCHEMA_PATH,
        schemaWith((s) => void s.required.pop()),
      ),
    ],
    [
      BRAIN_SCHEMA_PATH,
      present(
        BRAIN_SCHEMA_PATH,
        schemaWith((s) => delete s.properties.root),
      ),
    ],
    [
      BRAIN_SCHEMA_PATH,
      present(
        BRAIN_SCHEMA_PATH,
        schemaWith((s) => delete s.definitions.input),
      ),
    ],
  ])("names %s when it cannot be used, on every flow too", (name, bad) => {
    const c = brainCheckoutContract(checkout(bad));
    expect(c.errors.map((e) => e.file)).toEqual([name]);
    // Both copies stand in: the one it cannot use, and its partner.
    expect(c.ownCopies.map((o) => o.file)).toEqual([BRAIN_SCHEMA_PATH, BRAIN_CATALOG_PATH]);
    expect(c.ownCopies.find((o) => o.file === name)).toMatchObject({ unusable: true });
    expect(c.ownCopies.filter((o) => o.missing || o.unusable)).toHaveLength(1);
    expect(c.catalog.origin).toBe("stub");
    const adapter = createBrainAdapter(c.catalog, c.errors);
    const issues = adapter.validateSource(adapter.parse(build).doc!, { catalog: c.catalog });
    const broken = issues.filter((i) => i.code === "contract");
    expect(broken).toEqual([expect.objectContaining({ severity: "error" })]);
    expect(broken[0]?.message).toContain(name);
  });

  it("names both copies in use when one file is broken and its partner is fine", () => {
    const c = brainCheckoutContract(checkout(present(BRAIN_SCHEMA_PATH, "{")));
    expect(c.ownCopies).toEqual([
      { file: BRAIN_SCHEMA_PATH, what: "the rules for Brain flows", unusable: true },
      {
        file: BRAIN_CATALOG_PATH,
        what: "the list of activities a flow can use; the editor's own copy has only the shared ones",
      },
    ]);
  });

  it("says where a file that is not JSON goes wrong", () => {
    const c = brainCheckoutContract(checkout(present(BRAIN_SCHEMA_PATH, "{")));
    const adapter = createBrainAdapter(c.catalog, c.errors);
    const issues = adapter.validateSource(adapter.parse(build).doc!, { catalog: c.catalog });
    expect(issues.filter((i) => i.code === "contract").map((i) => i.message)).toEqual([
      `Can't read ${BRAIN_SCHEMA_PATH}: line 1, column 2 isn't valid JSON. The editor's own copy is used.`,
    ]);
  });
});
