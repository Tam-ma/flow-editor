import { describe, expect, it } from "vitest";
import { type ActionCatalog, checkEngine, END, requiredEngine } from "../src/index.ts";
import { catalog as base, graph, next, node } from "./helpers.ts";

const catalog: ActionCatalog = {
  ...base,
  engine: {
    baseline: "1.0.0",
    current: "2.1.0",
    features: { "kind:action": "1.0.0", "kind:loop": "2.0.0", "field:retry": "2.1.0" },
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
  it("is the highest engine among the features used, with the features that set it", () => {
    expect(requiredEngine(linear(), catalog)).toEqual({
      version: "1.0.0",
      because: ["kind:action"],
    });
    expect(requiredEngine(looping(), catalog)).toEqual({
      version: "2.1.0",
      because: ["field:retry"],
    });
    expect(requiredEngine(linear(), base)).toBeNull();
  });

  it("needs no declaration when the baseline engine runs the flow", () => {
    expect(checkEngine(linear(), catalog)).toEqual([]);
  });

  it("refuses a missing or too-low declaration, saying which features need more", () => {
    const missing = checkEngine(looping(), catalog);
    expect(missing.map((i) => i.code)).toEqual(["engine-too-low"]);
    expect(missing[0]?.message).toContain("2.1.0");
    const low = looping();
    low.requires = { engine: "2.0.0", pointer: "/requires/engine" };
    const [issue] = checkEngine(low, catalog);
    expect(issue?.pointer).toBe("/requires/engine");
    expect(issue?.message).toContain("field:retry");
    low.requires.engine = "2.1.0";
    expect(checkEngine(low, catalog)).toEqual([]);
  });
});
