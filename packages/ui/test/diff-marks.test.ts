import { diffGraphs, END, type FlowEdge, type FlowGraph } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { marksOf } from "../src/versions/marks.ts";

const graph = (ids: string[], edges: FlowEdge[]): FlowGraph =>
  ({
    id: "sample",
    version: "1.0.0",
    title: "",
    nodes: ids.map((id) => ({ id, kind: "action", pointer: "" })),
    edges,
  }) as unknown as FlowGraph;
const when = (from: string, label: string, to: string): FlowEdge => ({
  from,
  to,
  kind: "case",
  label,
});
const next = (from: string, to: string): FlowEdge => ({ from, to, kind: "next" });

describe("what is drawn of two versions", () => {
  const diff = diffGraphs(
    graph(["a", "b", "c"], [when("a", "x", "b"), when("a", "y", "c"), next("b", END)]),
    graph(["a", "b", "d"], [when("a", "x", "d"), when("a", "y > 1", "b"), next("b", "d")]),
  );
  const marks = marksOf(diff);
  const said = (state: string) =>
    diff.routes.filter((r) => r.state === state).map((r) => marks.route(r.edge)?.text);

  it("marks each step with a sign and a word, and leaves the same ones alone", () => {
    expect(marks.step("d")).toMatchObject({ sign: "+", word: "added" });
    expect(marks.step("c")).toMatchObject({ sign: "−", word: "removed" });
    expect(marks.step("a")).toBeUndefined();
  });

  it("says of each route whether it came, went or goes elsewhere", () => {
    // Where it went is drawn beside where it goes now.
    expect(said("moved")).toContain("→ x");
    expect(said("was")).toContain("− x");
    expect(said("added")).toEqual(["+ y > 1"]);
    expect(said("removed")).toEqual(["− y"]);
    for (const r of diff.routes) {
      const mark = marks.route(r.edge);
      if (r.state === "was" || r.state === "removed") expect(mark?.dash).toBeTruthy();
      else expect(mark?.dash).toBeUndefined();
    }
  });

  it("gives a route that moved the same port as before, and every route one", () => {
    const at = (state: string, from: string) => {
      const i = diff.routes.findIndex((r) => r.state === state && r.edge.from === from);
      return marks.handles[i];
    };
    expect(at("was", "a")).toBe(at("moved", "a"));
    expect(at("was", "b")).toBe(at("moved", "b"));
    const slots = marks.slots("a").map((s) => s.handle);
    expect(new Set(slots).size).toBe(slots.length);
    diff.routes.forEach((r, i) => {
      expect(marks.slots(r.edge.from).map((s) => s.handle)).toContain(marks.handles[i]);
    });
  });

  it("marks a step that only moved in the list", () => {
    const moved = marksOf(diffGraphs(graph(["a", "b", "c"], []), graph(["a", "c", "b"], [])));
    const marked = ["a", "b", "c"].flatMap((id) => moved.step(id)?.word ?? []);
    expect(marked).toEqual(["moved"]);
  });
});
