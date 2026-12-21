import { describe, expect, it } from "vitest";
import {
  type ActionCatalog,
  checkEngine,
  END,
  engineNeeds,
  parseEngineRequirement,
  requiredEngine,
} from "../src/index.ts";
import { catalog as base, graph, next, node } from "./helpers.ts";

const catalog: ActionCatalog = {
  ...base,
  engine: {
    baseline: 1,
    current: 3,
    features: { "kind:action": 1, "kind:loop": 2, "kind:outcome": 1, "field:retry": 3 },
  },
};

const linear = () => graph([node("a")], [next("a", END)]);
const looping = () =>
  graph(
    [
      node("l", { kind: "loop", action: undefined, maxIterations: 2 }),
      node("b", { retry: { max: 1 } }),
    ],
    [{ from: "l", to: "b", kind: "body" }, next("b", "l"), next("l", END)],
  );

describe("engine requirement", () => {
  it("reads >=N declarations", () => {
    expect(parseEngineRequirement(">=2")).toBe(2);
    expect(parseEngineRequirement(">=12")).toBe(12);
    expect(parseEngineRequirement(">= 12")).toBeNull();
    expect(parseEngineRequirement("3")).toBeNull();
    expect(parseEngineRequirement(">=02")).toBeNull();
    expect(parseEngineRequirement("^2")).toBeNull();
    expect(parseEngineRequirement(">=0")).toBeNull();
    expect(parseEngineRequirement(">=2.0")).toBeNull();
  });

  it("reads >=N.M where the source takes it: engines are whole, so a part above 0 needs the next", () => {
    const read = (text: string) => parseEngineRequirement(text, { parts: true });
    for (const [text, least] of [
      [">=2", 2],
      [">=2.0", 2],
      [">=2.0.00", 2],
      [">=1.1", 2],
      [">=1.0.1", 2],
      [">=2147483647.1", 2147483647],
    ] as const) {
      expect(read(text), text).toBe(least);
    }
    for (const text of [">=0", ">=0.1", ">=01", ">=1.", ">=.1", ">=1.x", ">= 1.0", ">=1..0"]) {
      expect(read(text), text).toBeNull();
    }
    for (const text of [">=2147483648", ">=1.2147483648"]) expect(read(text), text).toBeNull();
  });

  it("takes the form of a catalog whose engine has parts, in every check", () => {
    const parts = { ...catalog, engine: { ...catalog.engine!, parts: true as const } };
    const flow = looping();
    flow.requires = { engine: ">=3.0", pointer: "/requires/engine" };
    expect(checkEngine(flow, parts)).toEqual([]);
    expect(engineNeeds(flow, parts)).toEqual([{ name: "engine", least: "3", declared: true }]);
    expect(checkEngine(flow, catalog)).toHaveLength(1);
    expect(engineNeeds(flow, catalog)[0]?.doubt).toContain("cannot be read");
    flow.requires.engine = ">=2.0";
    expect(checkEngine(flow, parts).map((i) => i.code)).toEqual(["engine-too-low"]);
    flow.requires.engine = ">=x";
    expect(checkEngine(flow, parts)[0]?.message).toContain('">=2" or ">=2.1"');
  });

  it("is the highest engine among the features used, with the features that set it", () => {
    expect(requiredEngine(linear(), catalog)).toEqual({ version: 1, because: ["kind:action"] });
    expect(requiredEngine(looping(), catalog)).toEqual({ version: 3, because: ["field:retry"] });
    expect(requiredEngine(linear(), base)).toBeNull();
  });

  it("needs no declaration when the baseline engine runs the flow", () => {
    expect(checkEngine(linear(), catalog)).toEqual([]);
  });

  it("refuses a missing, unreadable or too-low declaration, saying which features need more", () => {
    const missing = checkEngine(looping(), catalog);
    expect(missing.map((i) => i.code)).toEqual(["engine-too-low"]);
    expect(missing[0]?.message).toContain(">=3");
    const low = looping();
    low.requires = { engine: ">=2", pointer: "/requires/engine" };
    const [issue] = checkEngine(low, catalog);
    expect(issue?.pointer).toBe("/requires/engine");
    expect(issue?.message).toContain("the Retry field");
    low.requires.engine = ">=3";
    expect(checkEngine(low, catalog)).toEqual([]);
    low.requires.engine = "three";
    expect(checkEngine(low, catalog).map((i) => i.code)).toEqual(["engine-too-low"]);
  });

  it("refuses a step kind no engine runs", () => {
    const g = graph(
      [node("p", { kind: "parallel", action: undefined }), node("a")],
      [{ from: "p", to: "a", kind: "fork" }, next("a", END)],
    );
    const issues = checkEngine(g, catalog);
    expect(issues.map((i) => [i.code, i.nodeId])).toEqual([["unsupported-kind", "p"]]);
  });
});
