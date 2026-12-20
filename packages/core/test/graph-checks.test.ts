import { describe, expect, it } from "vitest";
import { checkGraph, END } from "../src/index.ts";
import { catalog, graph, next, node } from "./helpers.ts";

const codes = (issues: { code: string }[]) => issues.map((i) => i.code).sort();

describe("checkGraph", () => {
  it("accepts a linear flow ending in an action with outcomes", () => {
    const g = graph(
      [node("scan"), node("share", { action: "repos.report" })],
      [next("scan", "share"), next("share", END)],
    );
    expect(checkGraph(g, { catalog })).toEqual([]);
  });

  it("reports a flow without steps", () => {
    expect(codes(checkGraph(graph([], []), { catalog }))).toEqual(["no-entry"]);
  });

  it("reports an unknown action on a reachable step", () => {
    const g = graph([node("a", { action: "repos.nope" })], [next("a", END)]);
    const issues = checkGraph(g, { catalog });
    expect(codes(issues)).toEqual(["unknown-action"]);
    expect(issues[0]?.nodeId).toBe("a");
    expect(issues[0]?.pointer).toBe("/stages/a");
  });

  it("refuses an action the product has but no flow can call, and says so", () => {
    const g = graph([node("a", { action: "repos.merge" })], [next("a", END)]);
    const other = { id: "repos.merge", title: "Merge", callable: false as const };
    const told = (o: object) =>
      checkGraph(g, { catalog: { ...catalog, notCallable: [{ ...other, ...o }] } });
    expect(codes(told({}))).toEqual(["unknown-action"]);
    expect(told({})[0]?.message).toBe(
      "step a runs repos.merge, which a flow cannot call: no flow step does this yet",
    );
    expect(told({ not_callable_reason: "It needs a person." })[0]?.message).toBe(
      "step a runs repos.merge, which a flow cannot call: It needs a person.",
    );
  });

  it("reports an action step with no action at all", () => {
    const g = graph([node("a", { action: undefined })], [next("a", END)]);
    expect(codes(checkGraph(g, { catalog }))).toEqual(["unknown-action"]);
  });

  it("reports unreachable steps", () => {
    const g = graph(
      [node("a"), node("orphan", { action: "repos.report" })],
      [next("a", END), next("orphan", END)],
    );
    const issues = checkGraph(g, { catalog });
    expect(codes(issues)).toEqual(["unreachable"]);
    expect(issues[0]?.nodeId).toBe("orphan");
  });

  it("reports a dead end: a step with no route out that cannot end the flow", () => {
    const g = graph([node("w", { kind: "wait", action: undefined })], []);
    expect(codes(checkGraph(g, { catalog }))).toEqual(["dead-end"]);
  });

  it("reports routes to steps that do not exist", () => {
    const g = graph([node("a")], [next("a", "ghost")]);
    expect(codes(checkGraph(g, { catalog }))).toEqual(["unknown-target"]);
  });

  it("reports a route for an outcome the action cannot produce", () => {
    const g = graph(
      [node("a", { routedOutcomes: ["found", "exploded"] })],
      [
        { from: "a", to: END, kind: "on", label: "found" },
        { from: "a", to: END, kind: "on", label: "exploded" },
      ],
    );
    const issues = checkGraph(g, { catalog });
    expect(codes(issues)).toEqual(["unknown-outcome"]);
    expect(issues[0]?.message).toContain("exploded");
  });

  it("reports an expected outcome the flow can never end with", () => {
    const g = graph([node("r", { action: "repos.report" })], [next("r", END)], {
      expectedOutcomes: [
        { outcome: "changed", pointer: "/triggers/x/outcomes/0" },
        { outcome: "vanished", pointer: "/triggers/x/outcomes/1" },
      ],
    });
    const issues = checkGraph(g, { catalog });
    expect(codes(issues)).toEqual(["missing-outcome"]);
    expect(issues[0]?.pointer).toBe("/triggers/x/outcomes/1");
  });

  it("counts outcome steps as endings", () => {
    const g = graph(
      [node("a"), node("done", { kind: "outcome", action: undefined, outcome: "vanished" })],
      [next("a", "done")],
      { expectedOutcomes: [{ outcome: "vanished", pointer: "/x" }] },
    );
    expect(checkGraph(g, { catalog })).toEqual([]);
  });

  it("reports a cycle that does not pass through a bounded loop", () => {
    const g = graph(
      [node("a"), node("b", { action: "repos.report" })],
      [next("a", "b"), next("b", "a"), { from: "b", to: END, kind: "on", label: "changed" }],
    );
    expect(codes(checkGraph(g, { catalog }))).toContain("unbounded-cycle");
  });

  it("accepts a cycle through a loop with a bound and reports a loop without one", () => {
    const ok = graph(
      [node("l", { kind: "loop", action: undefined, maxIterations: 3 }), node("body")],
      [{ from: "l", to: "body", kind: "body" }, next("body", "l"), next("l", END)],
    );
    expect(checkGraph(ok, { catalog })).toEqual([]);
    const bad = graph(
      [node("l", { kind: "loop", action: undefined }), node("body")],
      [{ from: "l", to: "body", kind: "body" }, next("body", "l"), next("l", END)],
    );
    expect(codes(checkGraph(bad, { catalog }))).toEqual(["unbounded-loop"]);
  });

  it("reports a parallel whose branches never meet at a join", () => {
    const g = graph(
      [node("p", { kind: "parallel", action: undefined }), node("x"), node("y")],
      [
        { from: "p", to: "x", kind: "fork" },
        { from: "p", to: "y", kind: "fork" },
        next("x", END),
        next("y", END),
      ],
    );
    const issues = checkGraph(g, { catalog });
    expect(codes(issues)).toEqual(["unjoined-parallel", "unjoined-parallel"]);
    expect(issues.map((i) => i.message).join(" ")).toMatch(/branch x .*branch y/);
  });

  it("accepts a parallel that joins", () => {
    const g = graph(
      [
        node("p", { kind: "parallel", action: undefined }),
        node("x"),
        node("y"),
        node("j", { kind: "join", action: undefined }),
        node("r", { action: "repos.report" }),
      ],
      [
        { from: "p", to: "x", kind: "fork" },
        { from: "p", to: "y", kind: "fork" },
        next("x", "j"),
        next("y", "j"),
        next("j", "r"),
        next("r", END),
      ],
    );
    expect(checkGraph(g, { catalog })).toEqual([]);
  });

  it("reports a step run by a role the action does not allow", () => {
    const g = graph([node("o", { action: "pr.open", role: "tester" })], [next("o", END)]);
    expect(codes(checkGraph(g, { catalog }))).toEqual(["role-not-allowed"]);
  });

  it("checks sub-flow calls against known flows and their pinned range", () => {
    const known = new Map([["shared.one", ["1.0.0", "1.3.0", "2.0.0"]]]);
    const mk = (callee: string, calleeRange?: string) =>
      graph(
        [node("c", { kind: "call", action: undefined, callee, calleeRange })],
        [next("c", END)],
      );
    expect(checkGraph(mk("shared.one", "^1.2"), { catalog, knownFlows: known })).toEqual([]);
    expect(codes(checkGraph(mk("shared.two", "^1"), { catalog, knownFlows: known }))).toEqual([
      "unknown-flow",
    ]);
    expect(codes(checkGraph(mk("shared.one", "^3"), { catalog, knownFlows: known }))).toEqual([
      "unsatisfied-range",
    ]);
  });

  it("ignores unknown actions on unreachable steps but still reports the step unreachable", () => {
    const g = graph([node("a"), node("z", { action: "nope" })], [next("a", END), next("z", END)]);
    expect(codes(checkGraph(g, { catalog }))).toEqual(["unreachable"]);
  });
});
