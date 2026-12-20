import { describe, expect, it } from "vitest";
import {
  defaultParams,
  defaultValue,
  END,
  edgeHandles,
  floorOf,
  issueNodeId,
  uniqueStepId,
} from "../src/index.ts";
import { catalog, graph, next, node } from "./helpers.ts";

describe("edge handles", () => {
  it("name each route by the slot it leaves from", () => {
    const edges = [
      next("a", "b"),
      { from: "a", to: END, kind: "on" as const, label: "failed" },
      { from: "b", to: "c", kind: "case" as const, label: "x > 1" },
      { from: "b", to: "d", kind: "case" as const, label: "x > 2" },
      { from: "b", to: END, kind: "else" as const },
      { from: "c", to: "d", kind: "fork" as const },
      { from: "c", to: "e", kind: "fork" as const },
      { from: "e", to: "f", kind: "timeout" as const },
    ];
    expect(edgeHandles(edges)).toEqual([
      "next",
      "on:failed",
      "case:0",
      "case:1",
      "else",
      "fork",
      "fork",
      "timeout",
    ]);
  });
});

describe("default parameters", () => {
  it("fill every required input with a value its schema takes, at the floor's ceiling", () => {
    const action = {
      id: "x.y",
      title: "x",
      level: 0,
      mutating: false,
      outcomes: [],
      floors: [{ param: "depth", max: 6 }],
      inputs: {
        type: "object",
        required: ["roots", "depth", "mode", "deep", "name", "ratio"],
        properties: {
          roots: { type: "array", items: { type: "string" } },
          depth: { type: "integer", minimum: 0 },
          mode: { enum: ["a", "b"] },
          deep: { type: "boolean" },
          name: { type: "string" },
          ratio: { type: "number", minimum: 2 },
          optional: { type: "string" },
        },
      },
    };
    expect(defaultParams(action)).toEqual({
      roots: [],
      depth: 6,
      mode: "a",
      deep: false,
      name: "",
      ratio: 2,
    });
  });

  it("are values the schema takes, or none", () => {
    const inputs = {
      required: ["some", "named", "rooted", "odd"],
      properties: {
        some: { type: "array", minItems: 2, items: { type: "integer", minimum: 3 } },
        named: { type: "string", minLength: 1 },
        rooted: { type: "array", minItems: 1, items: { type: "string", pattern: "^/" } },
        odd: { default: 5, type: "string" },
      },
    };
    expect(defaultParams({ ...catalog.actions[0]!, inputs, floors: [] })).toEqual({ some: [3, 3] });
  });

  it("give a value for each schema type", () => {
    expect(defaultValue({ type: "object" })).toEqual({});
    expect(defaultValue({ const: 3 })).toBe(3);
    expect(defaultValue({ default: "d", type: "string" })).toBe("d");
    expect(defaultValue({})).toBe(null);
  });
});

describe("floors", () => {
  it("find the floor that applies to a parameter", () => {
    const find = catalog.actions[0]!;
    expect(floorOf(find, "max_depth")).toEqual({ param: "max_depth", max: 6 });
    expect(floorOf(find, "roots")).toBeUndefined();
  });
});

describe("issue to step", () => {
  const g = graph(
    [node("a", { pointer: "/stages/0" }), node("b", { pointer: "/stages/1" })],
    [next("a", "b")],
  );

  it("uses the step an issue names", () => {
    expect(issueNodeId({ code: "dead-end", severity: "error", message: "", nodeId: "b" }, g)).toBe(
      "b",
    );
  });

  it("finds the step a pointer is inside", () => {
    const issue = {
      code: "schema" as const,
      severity: "error" as const,
      message: "",
      pointer: "/stages/1/params/x",
    };
    expect(issueNodeId(issue, g)).toBe("b");
    expect(issueNodeId({ ...issue, pointer: "/stages/10" }, g)).toBeUndefined();
    expect(issueNodeId({ ...issue, pointer: "/limits/x" }, g)).toBeUndefined();
  });
});

describe("unique step ids", () => {
  it("number a kind until the id is free", () => {
    expect(uniqueStepId("action", ["a"])).toBe("action_1");
    expect(uniqueStepId("gate", ["gate_1", "gate_2"])).toBe("gate_3");
  });
});
