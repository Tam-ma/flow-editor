// Regression tests for the findings of the first review of PR #1.
import { describe, expect, it } from "vitest";
import {
  checkFloors,
  checkGraph,
  checkParams,
  checkSchema,
  checkVersion,
  END,
  flowOutcomes,
  locate,
  MAX_DEPTH,
  parseJson,
  readValue,
  satisfies,
  validRange,
} from "../src/index.ts";
import { catalog, graph, next, node } from "./helpers.ts";

const codes = (issues: { code: string }[]) => issues.map((i) => i.code).sort();

describe("floors and params never throw on odd parameter shapes", () => {
  for (const def of [3, null, undefined]) {
    it(`a whole-params reference resolving to ${String(def)}`, () => {
      const g = graph([node("f", { params: { $param: "depth" } as never })], [next("f", END)], {
        params: {
          depth: def === undefined ? { type: "integer" } : { type: "integer", default: def },
        },
      });
      expect(() => checkFloors(g, catalog)).not.toThrow();
      expect(() => checkParams(g, catalog)).not.toThrow();
    });
  }
});

describe("cycles", () => {
  it("finds an unbounded cycle inside a bounded loop's body", () => {
    const g = graph(
      [
        node("l", { kind: "loop", action: undefined, maxIterations: 3 }),
        node("a", { routedOutcomes: ["failed"] }),
      ],
      [
        { from: "l", to: "a", kind: "body" },
        next("l", END),
        { from: "a", to: "a", kind: "on", label: "failed" },
        next("a", "l"),
      ],
    );
    expect(codes(checkGraph(g, { catalog }))).toEqual(["unbounded-cycle"]);
  });

  it("reports a loop with no way out after its last iteration", () => {
    const g = graph(
      [node("l", { kind: "loop", action: undefined, maxIterations: 3 }), node("a")],
      [{ from: "l", to: "a", kind: "body" }, next("a", "l")],
    );
    expect(codes(checkGraph(g, { catalog }))).toEqual(["dead-end"]);
  });

  it("handles a very long flow without overflowing the stack", () => {
    const n = 20000;
    const nodes = Array.from({ length: n }, (_, i) => node(`s${i}`));
    const edges = nodes.map((x, i) => next(x.id, i + 1 < n ? `s${i + 1}` : END));
    expect(() => checkGraph(graph(nodes, edges), { catalog })).not.toThrow();
  });
});

describe("parallel", () => {
  it("reports a branch that can leave without reaching its join", () => {
    const g = graph(
      [
        node("p", { kind: "parallel", action: undefined, join: "j" }),
        node("a", { routedOutcomes: ["failed"] }),
        node("b"),
        node("j", { kind: "join", action: undefined }),
        node("r", { action: "repos.report" }),
      ],
      [
        { from: "p", to: "a", kind: "fork" },
        { from: "p", to: "b", kind: "fork" },
        { from: "a", to: END, kind: "on", label: "failed" },
        next("a", "j"),
        next("b", "j"),
        next("j", "r"),
        next("r", END),
      ],
    );
    const issues = checkGraph(g, { catalog });
    expect(codes(issues)).toEqual(["unjoined-parallel"]);
    expect(issues[0]?.message).toContain("branch a");
  });
});

describe("outcome routes", () => {
  const routed = () =>
    graph(
      [
        node("r", { action: "repos.report", routedOutcomes: ["changed"] }),
        node("fixed", { kind: "outcome", action: undefined, outcome: "fixed" }),
      ],
      [{ from: "r", to: "fixed", kind: "on", label: "changed" }, next("r", END)],
    );

  it("the fallback route carries only the outcomes no route handles", () => {
    expect([...flowOutcomes(routed(), catalog)].sort()).toEqual(["failed", "fixed", "unchanged"]);
  });

  it("a trigger expecting a rerouted outcome is reported", () => {
    const g = routed();
    g.expectedOutcomes = [{ outcome: "changed", pointer: "/t" }];
    expect(codes(checkGraph(g, { catalog }))).toEqual(["missing-outcome"]);
  });

  it("when every outcome is routed the fallback is impossible and adds no reachability", () => {
    const g = graph(
      [
        node("r", { action: "repos.report", routedOutcomes: ["changed", "unchanged", "failed"] }),
        node("x", { kind: "outcome", action: undefined, outcome: "x" }),
        node("ghost", { kind: "outcome", action: undefined, outcome: "ghost" }),
      ],
      [
        { from: "r", to: "x", kind: "on", label: "changed" },
        { from: "r", to: "x", kind: "on", label: "unchanged" },
        { from: "r", to: "x", kind: "on", label: "failed" },
        next("r", "ghost"),
      ],
    );
    expect(codes(checkGraph(g, { catalog }))).toEqual(["unreachable"]);
  });

  it("moving an outcome away from the end is a major change", () => {
    const before = graph([node("r", { action: "repos.report" })], [next("r", END)]);
    const after = routed();
    after.version = "1.0.1";
    const issues = checkVersion(
      { graph: after, canonical: "b" },
      { graph: before, canonical: "a" },
      catalog,
    );
    expect(issues[0]?.message).toContain("major");
  });
});

describe("parameters", () => {
  it("a flow parameter with no default is given at run time, not missing", () => {
    const g = graph([node("f", { params: { max_depth: { $param: "depth" } } })], [next("f", END)], {
      params: { depth: { type: "integer" } },
    });
    expect(checkParams(g, catalog)).toEqual([]);
    expect(codes(checkFloors(g, catalog))).toEqual([]);
  });

  it("a default that does not match the parameter's type is reported", () => {
    const g = graph([node("f")], [next("f", END)], {
      params: { depth: { type: "string", default: 3, pointer: "/params/depth" } },
    });
    const issues = checkParams(g, catalog);
    expect(codes(issues)).toEqual(["bad-params"]);
    expect(issues[0]?.pointer).toBe("/params/depth/default");
  });

  it("references on call steps are checked too", () => {
    const g = graph(
      [
        node("c", {
          kind: "call",
          action: undefined,
          callee: "x",
          params: { d: { $param: "missing" } },
        }),
      ],
      [next("c", END)],
    );
    expect(codes(checkFloors(g, catalog))).toEqual(["unknown-param"]);
  });
});

describe("triggers", () => {
  it("a changed trigger rule is a major change", () => {
    const before = graph([node("r", { action: "repos.report" })], [next("r", END)], {
      triggerRules: { go: "{}" },
      triggers: ["go"],
    });
    const after = graph([node("r", { action: "repos.report" })], [next("r", END)], {
      triggerRules: { go: '{"skip_if_completed_within_secs":5}' },
      triggers: ["go"],
      version: "1.0.1",
    });
    const [issue] = checkVersion(
      { graph: after, canonical: "b" },
      { graph: before, canonical: "a" },
      catalog,
    );
    expect(issue?.message).toContain("major");
    expect(issue?.message).toContain("trigger go");
  });
});

describe("semver follows npm semver", () => {
  it.each([
    ["<=1.2", "1.2.9", true],
    [">1.2", "1.2.9", false],
    ["^*", "1.2.9", true],
    ["~*", "2.0.0", true],
  ])("%s with %s is %s", (range, v, ok) => {
    expect(satisfies(v, range)).toBe(ok);
  });

  it("rejects leading zeros and unsafe numbers", () => {
    expect(validRange("01.2.3")).toBe(false);
    const before = graph([node("r", { action: "repos.report" })], [next("r", END)], {
      version: "1000000000000000000000.0.0",
    });
    const after = graph([node("r", { action: "repos.find" })], [next("r", END)], {
      version: "1.0.0",
    });
    expect(() =>
      checkVersion({ graph: after, canonical: "b" }, { graph: before, canonical: "a" }, catalog),
    ).not.toThrow();
  });
});

describe("text positions", () => {
  it("a parse error points at its own line", () => {
    const text = '{\n  "a": nope,\n  "b": 1\n}';
    const { issues } = parseJson(text);
    expect(issues[0]?.offset).toBe(text.indexOf("nope"));
  });

  it("a BOM does not shift the error position", () => {
    const text = '﻿{\r\n  "a": 1,\r\n}';
    const { issues } = parseJson(text);
    expect(text.slice(0, issues[0]?.offset).split("\n").length).toBe(3);
  });

  it("reports a duplicate key, pointing at the one that counts", () => {
    const text = '{\n  "title": "T",\n  "title": false\n}';
    const { issues } = parseJson(text);
    expect(issues.map((i) => [i.code, i.severity])).toEqual([["parse", "error"]]);
    expect(locate(text, "/title")).toEqual({ line: 3, column: 12 });
  });

  it("very deep JSON gives a position or none, never a crash", () => {
    const deep = `${"[".repeat(20000)}${"]".repeat(20000)}`;
    expect(() => locate(deep, "/0/0/0")).not.toThrow();
  });

  it("refuses a text nested deeper than any reader of a flow takes, at that place", () => {
    const nested = (n: number) => `${"[".repeat(n)}${"]".repeat(n)}`;
    expect(parseJson(nested(MAX_DEPTH)).issues).toEqual([]);
    expect(parseJson(`{"a": ${nested(MAX_DEPTH)}}`)).toEqual({
      value: undefined,
      issues: [
        {
          code: "parse",
          severity: "error",
          message: expect.stringContaining(`nested more than ${MAX_DEPTH} levels deep`),
          offset: 6 + MAX_DEPTH - 1,
        },
      ],
    });
    // Brackets in a text are no nesting, nor are those that closed.
    expect(parseJson(JSON.stringify(["[".repeat(3000), '\\"{'])).issues).toEqual([]);
    expect(parseJson(`[${Array(3000).fill("[]").join(",")}]`).issues).toEqual([]);
    // Found without a call for each level, which no stack would have room for.
    expect(() => readValue(nested(1_000_000))).toThrow(/nested/);
    expect(readValue('\uFEFF{"a": 1}')).toEqual({ a: 1 });
  });
});

describe("schema wrappers", () => {
  it("keeps a oneOf failure when nothing more specific explains it", () => {
    expect(checkSchema({ oneOf: [{ type: "integer" }, { type: "number" }] }, 1)).toHaveLength(1);
  });
});

describe("no-entry has a location", () => {
  it("points at the steps", () => {
    const [issue] = checkGraph(graph([], [], { stepsPointer: "/stages" }), { catalog });
    expect(issue?.pointer).toBe("/stages");
  });
});
