import { describe, expect, it } from "vitest";
import { diffGraphs, END, type FlowEdge } from "../src/index.ts";
import { graph, next, node } from "./helpers.ts";

const on = (from: string, label: string, to: string, target?: string): FlowEdge => ({
  from,
  to,
  kind: "on",
  label,
  ...(target ? { target } : {}),
});
const when = (from: string, label: string, to: string): FlowEdge => ({
  from,
  to,
  kind: "case",
  label,
});

const states = (d: ReturnType<typeof diffGraphs>) =>
  Object.fromEntries([...d.steps].map(([id, s]) => [id, s]));
const routes = (d: ReturnType<typeof diffGraphs>) =>
  d.routes
    .filter((r) => r.state !== "same")
    .map((r) => `${r.state} ${r.edge.from} ${r.edge.label ?? r.edge.kind} ${r.edge.to}`)
    .sort();

describe("the graphs of two versions", () => {
  it("finds added and removed steps and keeps the others", () => {
    const d = diffGraphs(
      graph([node("a"), node("b")], [next("a", "b")]),
      graph([node("a"), node("c")], [next("a", "c")]),
    );
    expect(states(d)).toEqual({ a: "same", b: "removed", c: "added" });
    // A route that now goes elsewhere moved; where it went is kept to draw.
    expect(routes(d)).toEqual(["moved a next c", "was a next b"]);
    expect(d.routes.find((r) => r.state === "moved")?.was?.to).toBe("b");
  });

  it("finds the steps that moved in the list, and no more than have to have", () => {
    const g = (ids: string[]) =>
      graph(
        ids.map((i) => node(i)),
        [],
      );
    expect(diffGraphs(g(["a", "b", "c", "d"]), g(["a", "c", "d", "b"])).moved).toEqual(["b"]);
    expect(diffGraphs(g(["a", "b", "c"]), g(["a", "x", "b", "c"])).moved).toEqual([]);
    expect(diffGraphs(g(["a", "b"]), g(["b", "a"])).moved).toHaveLength(1);
  });

  it("pairs the routes of a step by what they are for", () => {
    const steps = [node("a"), node("b"), node("c")];
    const d = diffGraphs(
      graph(steps, [on("a", "ok", "b"), on("a", "bad", "c"), next("a", "b")]),
      graph(steps, [on("a", "ok", "c"), on("a", "late", END), next("a", "b")]),
    );
    expect(routes(d)).toEqual([
      "added a late $end",
      "moved a ok c",
      "removed a bad c",
      "was a ok b",
    ]);
  });

  it("sees a condition that changed on a route that goes the same way", () => {
    const steps = [node("a"), node("b"), node("c")];
    const d = diffGraphs(
      graph(steps, [when("a", "x > 1", "b"), when("a", "y", "c")]),
      graph(steps, [when("a", "x > 2", "b"), when("a", "y", "c")]),
    );
    const r = d.routes.filter((x) => x.state !== "same");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ state: "changed", was: { label: "x > 1" } });
  });

  it("counts an end of another sort as another place", () => {
    const steps = [node("a")];
    const d = diffGraphs(
      graph(steps, [on("a", "fail", END, "halt")]),
      graph(steps, [on("a", "fail", END, "escalate")]),
    );
    expect(d.routes.map((r) => r.state)).toEqual(["moved"]);
  });

  it("pairs side-by-side branches by where they go", () => {
    const fork = (to: string): FlowEdge => ({ from: "a", to, kind: "fork" });
    const steps = [node("a"), node("b"), node("c"), node("d")];
    const d = diffGraphs(
      graph(steps, [fork("b"), fork("c")]),
      graph(steps, [fork("c"), fork("d")]),
    );
    expect(routes(d)).toEqual(["added a fork d", "removed a fork b"]);
  });

  it("draws both versions as one graph, with what went", () => {
    const d = diffGraphs(
      graph([node("a"), node("b"), node("z")], [next("a", "b"), next("b", "z")]),
      graph([node("a"), node("z")], [next("a", "z")]),
    );
    expect(d.graph.nodes.map((n) => n.id)).toEqual(["a", "b", "z"]);
    expect(d.graph.edges).toEqual(d.routes.map((r) => r.edge));
    const known = new Set(d.graph.nodes.map((n) => n.id));
    for (const e of d.graph.edges) expect(known.has(e.from)).toBe(true);
  });
});
