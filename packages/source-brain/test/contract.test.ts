import { readFileSync } from "node:fs";
import { actionOf, schemaProblems } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  BRAIN_CONTRACT_FILES,
  brainCatalog,
  brainCheckoutContract,
  pinnedContract,
  readBrainCatalog,
  readBrainContract,
} from "../src/index.ts";
import { readBrainCheckout } from "../src/node.ts";
import { catalog, checkoutDir, contract } from "./helpers.ts";

const file = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
const schemaText = file("contract/brain-flow.schema.json");
const sampleCatalog = file(
  "fixtures/checkout/apps/tamma-elsa/flows/brain/catalog/activity-catalog.json",
);

describe("the Brain contract", () => {
  it("has a schema the editor can check in full", () => {
    expect(schemaProblems(pinnedContract.schema)).toEqual([]);
  });

  it("uses the same schema in the sample checkout as in the pinned copy", () => {
    expect(contract.schema).toEqual(pinnedContract.schema);
  });

  it("reads the schema and the catalog from a product checkout", () => {
    expect(contract.origin).toBe("exported");
    expect(pinnedContract.origin).toBe("stub");
    expect(contract.catalog.engine_version).toBe(2);
  });

  it("names the file a checkout lacks", () => {
    expect(() => readBrainCheckout(`${checkoutDir}/nowhere`)).toThrow(/brain-flow\.schema\.json/);
  });

  it.each([
    ["not JSON", "{", /^the activity catalog: line 1, column 2 isn't valid JSON$/],
    ["no activities", '{"catalog_version":1,"engine_version":1,"engines":[]}', /activities/],
    [
      "another format",
      sampleCatalog.replace('"catalog_version": 1', '"catalog_version": 2'),
      /catalog_version/,
    ],
    [
      "an activity twice",
      sampleCatalog.replace(
        '"Sample.RecordActivity",\n      "version"',
        '"Sample.PickActivity",\n      "version"',
      ),
      /listed twice/,
    ],
    ["a bound nothing keeps", sampleCatalog.replace('"max": 100', '"max": 0'), /allows nothing/],
    [
      "an engine older than its activities",
      sampleCatalog.replace('"engine_version": 2', '"engine_version": 1'),
      /engine/,
    ],
  ])("refuses a catalog with %s", (_, text, why) => {
    const r = readBrainContract(schemaText, text);
    expect("error" in r ? r.error : "").toMatch(why);
  });

  it.each(["inputs", "outputs", "outcomes"] as const)(
    "refuses a catalog that lists one of an activity's %s twice: which one holds is unknown",
    (what) => {
      const twice = JSON.parse(sampleCatalog);
      const start = twice.activities.find(
        (a: { type: string }) => a.type === "Sample.StartActivity",
      );
      const first = start[what][0];
      start[what].push(
        typeof first === "string" ? first : { ...first, safety_bounds: { min: 1, max: 5 } },
      );
      const r = readBrainContract(schemaText, JSON.stringify(twice));
      const name = typeof first === "string" ? first : first.name;
      expect("error" in r ? r.error : "").toMatch(
        new RegExp(`Sample.StartActivity.*${name}.*twice`),
      );
    },
  );

  it("refuses a schema that would check less than it says", () => {
    const r = readBrainContract(schemaText.replace('"minItems"', '"minitems"'), sampleCatalog);
    expect("error" in r ? r.error : "").toMatch(/schema.*minitems/);
  });

  it("names no real flow in the pinned catalog: no flows table, only shared activities", () => {
    expect(pinnedContract.catalog).not.toHaveProperty("flows");
    expect(pinnedContract.catalog.activities.map((a) => a.type)).toEqual([
      "Elsa.Finish",
      "Elsa.Flowchart",
      "Tamma.BrainCell.WaitForDesktopStepActivity",
      "Tamma.BrainCell.WaitForHumanResponseActivity",
    ]);
  });
});

describe("the action catalog", () => {
  it("lists every activity but the flowchart itself, with its outcomes", () => {
    expect(actionOf(catalog, "Sample.PickActivity")?.outcomes).toEqual(["Run", "Ask", "End"]);
    expect(actionOf(catalog, "Elsa.Finish")?.outcomes).toEqual([]);
    expect(actionOf(catalog, "Elsa.Flowchart")).toBeUndefined();
  });

  it("claims no level, effect or role, which Brain does not publish", () => {
    for (const a of catalog.actions) {
      expect(a).not.toHaveProperty("level");
      expect(a).not.toHaveProperty("mutating");
      expect(a).not.toHaveProperty("roles");
    }
  });

  it("gives each input its type, and each safety bound as a floor", () => {
    const start = actionOf(catalog, "Sample.StartActivity");
    expect(start?.inputs).toMatchObject({
      properties: { maxSteps: { type: "integer" }, dryRun: { type: "boolean" } },
    });
    expect(start?.floors).toContainEqual({ param: "maxSteps", min: 1, max: 100 });
    expect(start?.floors).toContainEqual({
      param: "waitSeconds",
      min: 60,
      max: 86400,
      unset: { below: 1 },
      note: "0 or less means no timeout",
    });
    expect(start?.floors).toContainEqual(
      expect.objectContaining({ param: "maxProbes", unset: { below: 0 } }),
    );
  });

  it("has the engine each activity, input and kind of step came with", () => {
    expect(catalog.engine).toMatchObject({ baseline: 1, current: 2 });
    expect(catalog.engine?.features).toMatchObject({
      "action:Sample.PickActivity": 1,
      "action:Sample.SummaryActivity": 2,
      "input:Sample.StartActivity.width": 2,
      "kind:wait": 1,
      "kind:parallel": 1,
    });
  });

  it("offers only the kinds of step the catalog has an activity for", () => {
    const kinds = Object.keys(brainCatalog(pinnedContract).engine?.features ?? {});
    expect(kinds).toContain("kind:wait");
    expect(kinds).toContain("kind:outcome");
    expect(kinds).not.toContain("kind:parallel");
    expect(kinds).not.toContain("kind:call");
  });
});

/** The contract files of the sample checkout, as a host hands them over. */
const sourceFiles = () =>
  BRAIN_CONTRACT_FILES.map((name) => ({
    name,
    state: "present" as const,
    text: readFileSync(`${checkoutDir}/${name}`, "utf8"),
  }));

describe("the words of the catalog", () => {
  /** The sample catalog with one input whose words are not a text. */
  const odd = (key: "description" | "display_name") => {
    const c = JSON.parse(sampleCatalog);
    const input = c.activities.find((a: { inputs: unknown[] }) => a.inputs.length).inputs[0];
    input[key] = 123;
    return JSON.stringify(c);
  };

  it.each(["description", "display_name"] as const)("refuses a %s that is not a text", (key) => {
    expect(readBrainCatalog(odd(key))).toEqual({ error: expect.stringMatching(key) });
  });

  it("says which file is missing apart from which copies are in use: both of the pair", () => {
    const files = sourceFiles().filter((f) => !f.name.endsWith("brain-flow.schema.json"));
    const read = brainCheckoutContract(files);
    expect(read.ownCopies.map((c) => [c.file.split("/").pop(), c.missing ?? false])).toEqual([
      ["brain-flow.schema.json", true],
      ["activity-catalog.json", false],
    ]);
    expect(read.ownCopies[1]?.what).toContain("only the shared ones");
  });

  it("falls back on the copy here, rather than fail later", () => {
    const files = sourceFiles().map((f) =>
      f.name.endsWith("activity-catalog.json") ? { ...f, text: odd("description") } : f,
    );
    const read = brainCheckoutContract(files);
    expect(read.errors.map((e) => e.message).join()).toMatch(/description/);
    expect(read.catalog.actions.length).toBeGreaterThan(0);
  });
});
