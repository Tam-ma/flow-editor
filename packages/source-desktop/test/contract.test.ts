// The contract a checkout publishes, read in place of the bundled copies.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type ContractFile, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { DESKTOP_CONTRACT_FILES, desktopCatalog, desktopContract } from "../src/index.ts";

const read = (p: string) =>
  readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), "utf8");
const listing = read("fixtures/flows/sample.repos.list/1.0.0.json");
const v1 = read("contract/shared-flow.schema.v1.json");
const v2 = read("contract/flow-definition.v2.stub.schema.json");
const catalog = read("contract/action-catalog.stub.json");

const { schemaV1: V1, schemaV2: V2, catalog: CATALOG } = DESKTOP_CONTRACT_FILES;

/** The files as the host gives them: a text is there, an `Error` cannot be read. */
function files(given: Record<string, string | Error> = {}): ContractFile[] {
  return Object.values(DESKTOP_CONTRACT_FILES).map((name) => {
    const f = given[name];
    if (f === undefined) return { state: "missing", name };
    if (f instanceof Error) return { state: "unreadable", name, message: f.message };
    return { state: "present", name, text: f };
  });
}

const issues = (c: ReturnType<typeof desktopContract>, text = listing) =>
  validateText(c.adapter, text, { catalog: c.catalog }).issues;

describe("the contract files", () => {
  it("have fixed names next to the definitions", () => {
    expect(Object.values(DESKTOP_CONTRACT_FILES)).toEqual([
      "shared-flow.schema.json",
      "flow-definition.v2.schema.json",
      "flow-catalog.v1.json",
    ]);
  });
});

describe("a checkout without contract files", () => {
  it("is checked against the editor's own copies, each named with what it holds", () => {
    const c = desktopContract(files());
    expect(c.catalog).toBe(desktopCatalog);
    expect(c.errors).toEqual([]);
    expect(c.ownCopies).toEqual([
      { file: V1, what: "the rules for flows of format 1", format: 1, missing: true },
      { file: V2, what: "the rules for flows of format 2", format: 2, missing: true },
      { file: CATALOG, what: "the list of actions a flow can use", missing: true },
    ]);
    expect(issues(c)).toEqual([]);
  });

  it("names only what is missing", () => {
    const c = desktopContract(files({ [V2]: v2, [CATALOG]: catalog }));
    expect(c.ownCopies?.map((o) => o.file)).toEqual([V1]);
  });

  it("names its own copy for format 2 only when that can be used", () => {
    const copies = (definitionFormat: number) =>
      desktopContract(
        files({
          [V1]: v1,
          [CATALOG]: JSON.stringify({ ...JSON.parse(catalog), definitionFormat }),
        }),
      ).ownCopies.map((o) => o.file);
    expect(copies(1)).toEqual([]);
    expect(copies(2)).toEqual([V2]);
  });

  it("uses none of its own once nothing is missing", () => {
    const c = desktopContract(files({ [V1]: v1, [V2]: v2, [CATALOG]: catalog }));
    expect(c.ownCopies).toEqual([]);
    expect(c.errors).toEqual([]);
  });
});

describe("a checkout with contract files", () => {
  it("checks definitions against the checkout's schema", () => {
    const schema = JSON.parse(v1);
    schema.required.push("owner");
    const c = desktopContract(files({ [V1]: `\ufeff${JSON.stringify(schema)}` }));
    expect(c.errors).toEqual([]);
    expect(issues(c).map((i) => i.message)).toEqual(["Owner is missing"]);
  });

  it("uses each format's own schema", () => {
    const schema = JSON.parse(v2);
    schema.required.push("owner");
    const c = desktopContract(files({ [V2]: JSON.stringify(schema) }));
    expect(issues(c)).toEqual([]);
    const doc = JSON.parse(listing);
    const text = JSON.stringify({ ...doc, format: 2, requires: { engine: ">=2" } });
    const found = validateText(c.adapter, text, { catalog: c.catalog, engine: 2 }).issues;
    expect(found.map((i) => i.message)).toContain("Owner is missing");
  });

  it("uses the checkout's catalog", () => {
    const cat = JSON.parse(catalog);
    delete cat.origin;
    cat.version = "7";
    cat.actions = cat.actions.filter((a: { id: string }) => a.id !== "repos.report");
    cat.engine.current = 3;
    const c = desktopContract(files({ [CATALOG]: JSON.stringify(cat) }));
    expect(c.errors).toEqual([]);
    expect(c.catalog).toMatchObject({ version: "7", origin: "exported", engine: { current: 3 } });
    expect(issues(c).map((i) => i.code)).toContain("unknown-action");
  });
});

describe("a catalog that lists all Desktop can do", () => {
  it("is read with the head Desktop gives it", () => {
    const head = {
      source: "tamma-desktop",
      version: 1,
      definitionFormat: 1,
      triggers: [{ id: "person-request" }],
    };
    const { origin: _, note: __, ...cat } = JSON.parse(catalog);
    cat.engine.features["trigger:person-request"] = 1;
    const c = desktopContract(files({ [CATALOG]: JSON.stringify({ ...cat, ...head }) }));
    expect(c.errors).toEqual([]);
    expect(c.catalog).toMatchObject({ source: "desktop", version: "1", origin: "exported" });
    for (const wrong of [{ source: "tamma-brain" }, { version: 1.5 }, { version: "" }]) {
      const text = JSON.stringify({ ...cat, ...head, ...wrong });
      expect(desktopContract(files({ [CATALOG]: text })).errors).toHaveLength(1);
    }
  });

  it("is used, and a step may only run what a flow can call", () => {
    const cat = JSON.parse(catalog);
    const {
      inputs: _,
      outcomes: __,
      floors: ___,
      ...report
    } = cat.actions.find((a: { id: string }) => a.id === "repos.report");
    cat.actions = cat.actions
      .filter((a: { id: string }) => a.id !== "repos.report")
      .map((a: object) => ({ ...a, callable: true, matrix_action: "sample.id" }));
    cat.actions.unshift({ ...report, callable: false });
    cat.levels = [{ level: 0, title: "Never asks", description: "Runs without asking." }];
    const c = desktopContract(files({ [CATALOG]: JSON.stringify(cat) }));
    expect(c.errors).toEqual([]);
    expect(c.catalog.actions.map((a) => a.id)).not.toContain("repos.report");
    expect(issues(c).map((i) => i.message)).toContainEqual(
      expect.stringContaining("repos.report, which a flow cannot call"),
    );
  });
});

describe("Desktop's own ceilings", () => {
  const withMax = (max: number) => {
    const c = JSON.parse(catalog);
    c.actions[0].floors[0].max = max;
    return desktopContract(files({ [CATALOG]: JSON.stringify(c) }));
  };
  const depth = (n: number) => listing.replace(/"max_depth": \d+/, () => `"max_depth": ${n}`);

  it("may be tightened by the checkout's catalog", () => {
    const c = withMax(5);
    expect(c.errors).toEqual([]);
    expect(issues(c, depth(5))).toEqual([]);
    expect(issues(c, depth(6)).map((i) => i.code)).toEqual(["loosened-floor"]);
  });

  it("have no value that is free of them", () => {
    for (const free of [{ unset: { below: 10 } }, { zero: "unbounded" }]) {
      const c = JSON.parse(catalog);
      Object.assign(c.actions[0].floors[0], free);
      const read = desktopContract(files({ [CATALOG]: JSON.stringify(c) }));
      expect(read.errors.map((e) => e.message)).toEqual([
        "max_depth of action repos.find has values its ceiling does not hold for, looser than the 6 Desktop's code keeps",
      ]);
      expect(issues(read, depth(9)).map((i) => i.code)).toEqual(["contract", "loosened-floor"]);
    }
  });

  it("hold when the catalog is refused", () => {
    expect(issues(withMax(12), depth(9)).map((i) => i.code)).toEqual([
      "contract",
      "loosened-floor",
    ]);
  });
});

describe("a run-time parameter", () => {
  it("leaves its siblings checked", () => {
    const sample = JSON.parse(read("fixtures/flows/sample.review/1.2.0.json"));
    const check = () =>
      validateText(desktopContract(files()).adapter, JSON.stringify(sample), {
        catalog: desktopCatalog,
        engine: 2,
      }).issues;
    const before = check();
    delete sample.params.depth.default;
    expect(check()).toEqual(before);
    const step = sample.stages.find((s: { action?: string }) => s.action === "repos.find");
    step.params.roots = 7;
    step.params.nonsense = true;
    expect(check().map((i) => i.message)).toEqual(
      expect.arrayContaining([
        `step ${step.stage_id}: must be a list`,
        `step ${step.stage_id}: Nonsense is not a field here`,
      ]),
    );
  });
});

describe("a contract file that cannot be used", () => {
  const cat = (change: (c: Record<string, unknown>) => void) => {
    const c = JSON.parse(catalog);
    change(c);
    return JSON.stringify(c);
  };
  // biome-ignore lint/suspicious/noExplicitAny: a catalog on its way to being wrong
  const action = (change: (a: any) => void) =>
    cat((c) => {
      change((c.actions as unknown[])[0]);
    });
  const cases: [what: string, file: string, content: string | Error, says: RegExp][] = [
    ["unreadable", CATALOG, new Error("permission denied"), /permission denied/],
    ["not JSON", CATALOG, "{", /^line 1, column 2 isn't valid JSON$/],
    ["not JSON", V1, "", /^line 1, column 1 isn't valid JSON$/],
    ["a repeated key", CATALOG, '{"source":"desktop","source":"desktop"}', /is written twice/],
    ["not an object", V2, "[]", /a JSON Schema is an object/],
    ["a schema that cannot be used", V1, '{"type":"strnig"}', /\/type/],
    ["an empty catalog", CATALOG, "{}", /missing field "actions"/],
    ["another source's catalog", CATALOG, cat((c) => (c.source = "lite")), /\/source.*"desktop"/],
    [
      "an action without outcomes",
      CATALOG,
      action((a) => delete a.outcomes),
      /\/actions\/0.*"outcomes"/,
    ],
    [
      "a floor without a bound",
      CATALOG,
      action((a) => delete a.floors[0].max),
      /the floor on max_depth of action repos\.find sets no bound/,
    ],
    [
      "a ceiling above Desktop's own",
      CATALOG,
      action((a) => (a.floors[0].max = 12)),
      /max_depth.*repos\.find.*12.*looser than.*6/,
    ],
    [
      "a missing ceiling",
      CATALOG,
      action((a) => (a.floors = a.floors.slice(0, 2))),
      /deadline_ms.*repos\.find.*looser than.*10,?000/,
    ],
    [
      "only a lower bound",
      CATALOG,
      action((a) => (a.floors[1] = { param: "max_entries", min: 1 })),
      /max_entries.*repos\.find.*looser than.*50,?000/,
    ],
    ["a schema without a draft name", V1, '{"$schema":7}', /\/\$schema/],
    ["a misspelled keyword", V1, '{"requierd":["id"]}', /\/requierd.*not a keyword/],
    ["a reference to itself", V2, '{"$ref":"#"}', /\/\$ref.*refers back to itself/],
    ["unusable action inputs", CATALOG, action((a) => (a.inputs.type = 7)), /repos\.find.*\/type/],
    [
      "an action listed twice",
      CATALOG,
      action((a) => (a.id = "repos.record")),
      /repos\.record.*twice/,
    ],
    [
      "an engine table that is not one",
      CATALOG,
      cat((c) => (c.engine = { current: "2" })),
      /\/engine/,
    ],
  ];

  it.each(cases)("%s (%s) is an error, never a silent fallback", (_what, name, content, says) => {
    const c = desktopContract(files({ [name]: content }));
    expect(c.errors).toHaveLength(1);
    expect(c.errors[0]?.file).toBe(name);
    expect(c.errors[0]?.message).toMatch(says);
    // It is there, so the checkout does have it; the editor's own copy stands in all the same.
    const copy = c.ownCopies?.find((o) => o.file === name);
    expect(copy).toMatchObject({ unusable: true });
    expect(copy?.missing).toBeUndefined();
    const found = issues(c);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: "contract", severity: "error" });
    expect(found[0]?.message).toContain(name);
    if (typeof content === "string" && content.length < 2) {
      expect(found[0]?.message).toMatch(
        /^Can't read .+\.json: line 1, column \d+ isn't valid JSON\. The editor's own copy is used\.$/,
      );
    }
  });
});
