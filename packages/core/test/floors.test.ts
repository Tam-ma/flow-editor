import { describe, expect, it } from "vitest";
import { checkFloors, END } from "../src/index.ts";
import { catalog, graph, next, node } from "./helpers.ts";

describe("checkFloors", () => {
  it("accepts values that tighten the floor", () => {
    const g = graph([node("f", { params: { max_depth: 3, deadline_ms: 2000 } })], [next("f", END)]);
    expect(checkFloors(g, catalog)).toEqual([]);
  });

  it("refuses a value above a ceiling, naming the floor", () => {
    const g = graph([node("f", { params: { max_depth: 7 } })], [next("f", END)]);
    const [issue, ...rest] = checkFloors(g, catalog);
    expect(rest).toEqual([]);
    expect(issue?.code).toBe("loosened-floor");
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toContain("max_depth");
    expect(issue?.message).toContain("6");
    expect(issue?.pointer).toBe("/stages/f/params/max_depth");
  });

  it("refuses a value below a minimum", () => {
    const g = graph([node("f", { params: { deadline_ms: 0 } })], [next("f", END)]);
    expect(checkFloors(g, catalog).map((i) => i.code)).toEqual(["loosened-floor"]);
  });

  it("checks a parameter reference by the parameter's default", () => {
    const g = graph([node("f", { params: { max_depth: { $param: "depth" } } })], [next("f", END)], {
      params: { depth: { type: "integer", default: 9 } },
    });
    expect(checkFloors(g, catalog).map((i) => i.code)).toEqual(["loosened-floor"]);
  });

  it("reports a reference to a parameter the flow does not declare", () => {
    const g = graph([node("f", { params: { max_depth: { $param: "nope" } } })], [next("f", END)]);
    expect(checkFloors(g, catalog).map((i) => i.code)).toEqual(["unknown-param"]);
  });

  it("checks flow limits and loop bounds against the flow floors", () => {
    const g = graph(
      [node("l", { kind: "loop", action: undefined, maxIterations: 11 }), node("b")],
      [{ from: "l", to: "b", kind: "body" }, next("b", "l"), next("l", END)],
      { limits: { max_steps: 500 } },
    );
    const issues = checkFloors(g, catalog);
    expect(issues.map((i) => i.code)).toEqual(["loosened-floor", "loosened-floor"]);
    expect(issues.map((i) => i.pointer)).toEqual(["/limits/max_steps", "/stages/l/max_iterations"]);
  });

  it("refuses a non-number where a floor applies", () => {
    const g = graph([node("f", { params: { max_depth: "deep" } })], [next("f", END)]);
    expect(checkFloors(g, catalog).map((i) => i.code)).toEqual(["loosened-floor"]);
  });
});
