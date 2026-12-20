import { describe, expect, it } from "vitest";
import {
  type CatalogAction,
  defaultParams,
  floorOf,
  inputFields,
  readCatalog,
} from "../src/index.ts";

const action = (over: Partial<CatalogAction> = {}): CatalogAction => ({
  id: "a",
  title: "A",
  level: 0,
  mutating: false,
  inputs: { type: "object" },
  outcomes: ["done"],
  floors: [],
  ...over,
});
const catalog = (over: Record<string, unknown> = {}) => ({
  source: "desktop",
  version: "1",
  flowFloors: [],
  actions: [action()],
  engine: { baseline: 1, current: 1, features: {} },
  ...over,
});
const error = (c: unknown) => {
  const r = readCatalog(JSON.stringify(c), "desktop");
  return "error" in r ? r.error : null;
};

describe("a catalog from a checkout", () => {
  it("may hold more than the editor reads, and roles or none", () => {
    const c = catalog({
      generated: { by: "a test" },
      actions: [action({ roles: ["owner"] }), { ...action({ id: "b" }), extra: 1 }],
    });
    expect(error(c)).toBeNull();
  });

  it("must bound each floor it lists", () => {
    const floors = (f: unknown[]) => catalog({ actions: [action({ floors: f as never })] });
    expect(error(floors([{ param: "d", max: 6 }]))).toBeNull();
    expect(
      error(
        floors([
          { param: "d", min: 1 },
          { param: "d", max: 6 },
        ]),
      ),
    ).toBeNull();
    expect(error(floors([{ param: "d" }]))).toContain("the floor on d of action a sets no bound");
    expect(error(catalog({ flowFloors: [{ param: "max_steps", note: "n" }] }))).toContain(
      "the flow floor on max_steps sets no bound",
    );
    const apart = "the floor on d of action a allows nothing: its min 7 is above its max 6";
    expect(error(floors([{ param: "d", min: 7, max: 6 }]))).toContain(apart);
    expect(
      error(
        floors([
          { param: "d", min: 7 },
          { param: "d", max: 6 },
        ]),
      ),
    ).toContain(apart);
  });

  it("has a version that is text, or a whole number that can be counted", () => {
    const most = Number.MAX_SAFE_INTEGER;
    for (const version of ["1.2", 0, 1, most]) expect(error(catalog({ version }))).toBeNull();
    for (const version of ["", -1, 1.5, most + 1, 1e300, null]) {
      expect(error(catalog({ version })), String(version)).toContain("/version");
    }
  });

  it("has a version that is a whole number as it is written", () => {
    const text = (v: string) =>
      JSON.stringify(catalog({ version: 7 })).replace('"version":7', `"version":${v}`);
    const said = (v: string) => {
      const r = readCatalog(text(v), "desktop");
      return "error" in r ? r.error : r.catalog.version;
    };
    expect(said("12")).toBe("12");
    for (const v of ["1.99999999999999999", "1e-500", "1.0", "1e2", "-0"]) {
      expect(said(v), v).toContain("/version");
    }
  });

  it("lists the ids that are built in as text of any shape, or not at all", () => {
    const ids = ["no-dot", "sample.core", "A b"];
    const r = readCatalog(JSON.stringify(catalog({ built_in: ids })), "desktop");
    expect("catalog" in r && r.catalog.built_in).toEqual(ids);
    expect(error(catalog({ built_in: [] }))).toBeNull();
    for (const built_in of [{}, "sample.core", null, [1], [""], [{ id: "sample.core" }]]) {
      expect(error(catalog({ built_in })), JSON.stringify(built_in)).toContain("/built_in");
    }
  });

  it("says its definition format and triggers in a way that can be read, or not at all", () => {
    const ok = { definitionFormat: 2, triggers: [{ id: "asked", title: "Asked" }, { id: "late" }] };
    expect(error(catalog(ok))).toBeNull();
    for (const definitionFormat of ["1", 0, 1.5, -1]) {
      expect(error(catalog({ definitionFormat }))).toContain("/definitionFormat");
    }
    for (const triggers of [{}, ["asked"], [{ title: "Asked" }], [{ id: "a", title: 1 }]]) {
      expect(error(catalog({ triggers }))).toContain("/triggers");
    }
    expect(error(catalog({ triggers: [{ id: "a" }, { id: "a" }] }))).toContain(
      "trigger a is listed twice",
    );
  });

  it("has an engine table of integers that can be counted", () => {
    const engine = (current: unknown) =>
      catalog({ engine: { baseline: 1, current, features: {} } });
    expect(error(engine(1.5))).toContain("/engine/current");
    expect(error(engine(1e300))).toContain("/engine/current");
    expect(error(engine(4294967295))).toBeNull();
  });

  it("reads every bound a parameter has, listed apart or together", () => {
    const a = action({
      floors: [
        { param: "d", min: 1 },
        { param: "d", max: 9, note: "n" },
        { param: "d", max: 6 },
      ],
    });
    expect(floorOf(a, "d")).toEqual({ param: "d", min: 1, max: 6, note: "n" });
    expect(floorOf(a, "e")).toBeUndefined();
  });

  it("keeps every kind of bound, the tightest of each", () => {
    const a = action({
      floors: [
        { param: "t", maxChars: 9, zero: "unbounded" },
        { param: "t", maxChars: 5, minChars: 1 },
        { param: "one", maxItems: 2, path: "x.one" },
      ],
    });
    expect(floorOf(a, "t")).toEqual({ param: "t", minChars: 1, maxChars: 5 });
    expect(floorOf(a, "one")).toEqual({ param: "one", maxItems: 2, path: "x.one" });
  });

  it("keeps the actions no flow can call apart from those a step can run", () => {
    const other = {
      id: "b",
      title: "B",
      level: 101,
      mutating: true,
      callable: false,
      description: "Does b.",
      group: { id: "g", title: "G" },
    };
    const c = {
      ...catalog(),
      actions: [other, { ...action(), callable: true, matrix_action: "m" }],
    };
    const r = readCatalog(JSON.stringify(c), "desktop");
    if ("error" in r) throw new Error(r.error);
    expect(r.catalog.actions.map((a) => a.id)).toEqual(["a"]);
    expect(r.catalog.notCallable).toEqual([other]);
  });

  it("needs inputs, outcomes and floors of an action a step can run, and says which one", () => {
    for (const callable of [undefined, true]) {
      for (const field of ["inputs", "outcomes", "floors", "level", "mutating"]) {
        const bare = { ...action({ id: "b" }), callable, [field]: undefined };
        expect(error(catalog({ actions: [action(), bare] }))).toBe(
          `/actions/1: missing field "${field}"`,
        );
      }
    }
  });

  it("reads callable as true or false only, and an id once over both kinds", () => {
    expect(error(catalog({ actions: [{ ...action(), callable: "false" }] }))).toContain("callable");
    const both = [action(), { id: "a", title: "A", callable: false }];
    expect(error(catalog({ actions: both }))).toContain("action a is listed twice");
  });

  const read = (c: unknown) => {
    const r = readCatalog(JSON.stringify(c), "desktop");
    if ("error" in r) throw new Error(r.error);
    return r.catalog;
  };

  it("keeps what is only shown when it can be read, and never refuses a catalog for it", () => {
    const good = {
      description: "Does a.",
      group: { id: "g", title: "G" },
      matrix_action: "m",
      outcome_descriptions: { done: "It is done." },
    };
    expect(read(catalog({ actions: [{ ...action(), ...good }] })).actions[0]).toMatchObject(good);
    const bad = {
      description: 1,
      group: "repositories",
      matrix_action: {},
      outcome_descriptions: [],
    };
    expect(read(catalog({ actions: [{ ...action(), ...bad }] })).actions).toEqual([action()]);
    const always = { level: 101, title: "Always asks" };
    expect(read(catalog({ levels: [always] })).levels).toEqual([always]);
    expect(read(catalog({ levels: [always, { title: "No level" }] })).levels).toBeUndefined();
  });

  it("takes nothing a step would need from an action no flow can call", () => {
    const other = { ...action({ inputs: { type: "bad" } }), callable: false };
    expect(read(catalog({ actions: [other] })).notCallable).toEqual([
      { id: "a", title: "A", level: 0, mutating: false, callable: false },
    ]);
  });

  it("refuses a floor whose parts are of the wrong kind", () => {
    const said = (f: object) => error(catalog({ actions: [action({ floors: [f] as never })] }));
    expect(said({ param: "d", max: 6, unset: null })).toContain("unset");
    expect(said({ param: "d", max: 6, unset: {} })).toContain("below");
    expect(said({ param: "d", maxItems: "6" })).toContain("maxItems");
    expect(said({ param: "d", chars: 7 })).toContain("chars");
    expect(said({ param: "d", max: 6, unset: { below: 0 }, zero: "unbounded" })).toBeNull();
  });

  it("never throws", () => {
    for (const text of ["", "[]", "null", "{", `${"[".repeat(20000)}`]) {
      expect(readCatalog(text, "desktop")).toEqual({ error: expect.any(String) });
    }
  });
});

describe("the fields of an action's inputs", () => {
  const inputs = {
    $ref: "#/$defs/Find",
    $defs: {
      Find: {
        type: "object",
        required: ["depth", "mode"],
        allOf: [{ $ref: "#/$defs/Common" }],
        properties: {
          depth: { $ref: "#/$defs/Depth", description: "how deep" },
          mode: { $ref: "#/$defs/Mode" },
          names: { type: "array", items: { $ref: "#/$defs/Name" } },
        },
      },
      Common: { required: ["dry"], properties: { dry: { type: "boolean" } } },
      Depth: { type: "integer", minimum: 2, description: "a depth" },
      Mode: { $ref: "#/$defs/ModeNames" },
      ModeNames: { enum: ["fast", "slow"] },
      Name: { type: "string" },
    },
  };

  it("are found behind local references", () => {
    const f = inputFields(inputs);
    expect(Object.keys(f.properties)).toEqual(["depth", "mode", "names", "dry"]);
    expect(f.required).toEqual(["depth", "mode", "dry"]);
    expect(f.properties.depth).toMatchObject({
      type: "integer",
      minimum: 2,
      description: "how deep",
    });
    expect(f.properties.mode).toMatchObject({ enum: ["fast", "slow"] });
    expect(f.properties.names).toMatchObject({ type: "array", items: { type: "string" } });
  });

  it("start from values they take", () => {
    expect(defaultParams(action({ inputs }))).toEqual({ depth: 2, mode: "fast", dry: false });
  });

  it("start at 0 where a number may be, whatever the smallest one is", () => {
    const inputs = {
      required: ["a", "b", "c", "d"],
      properties: {
        a: { type: "integer", format: "int32" },
        b: { type: "integer", format: "uint8", minimum: 2 },
        c: { type: "integer", maximum: -3 },
        d: { type: "integer", minimum: -5 },
      },
    };
    expect(defaultParams(action({ inputs }))).toEqual({ a: 0, b: 2, c: -3, d: 0 });
  });

  it("are none when the inputs have none", () => {
    expect(inputFields({ type: "object" })).toEqual({ properties: {}, required: [] });
    expect(inputFields(undefined)).toEqual({ properties: {}, required: [] });
  });
});
