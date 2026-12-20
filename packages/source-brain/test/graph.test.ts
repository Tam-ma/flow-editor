import { checkGraph, reachable } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { toGraph } from "../src/index.ts";
import { build, catalog, changed, route, sampleCheck, step } from "./helpers.ts";

const graph = (change: Parameters<typeof changed>[1] = () => {}, source = build) =>
  toGraph(changed(source, change), catalog);

describe("a Brain flow as a graph", () => {
  it("takes its id, version, title and engine from where Brain keeps them", () => {
    const g = graph();
    expect(g).toMatchObject({
      source: "brain",
      id: "sample-build",
      version: "1.0.0",
      title: "Sample Build",
      entry: "Begin",
      requires: { engine: ">=1", pointer: "/requires/engine" },
    });
  });

  it("draws each activity as the kind of step it is", () => {
    const kinds = Object.fromEntries(graph().nodes.map((n) => [n.id, n.kind]));
    expect(kinds).toEqual({
      Begin: "action",
      Pick: "action",
      RunTask: "wait",
      AskPerson: "wait",
      Record: "action",
      Split: "parallel",
      WriteDocs: "wait",
      MakePackage: "wait",
      Meet: "join",
      CheckIt: "call",
      Report: "action",
      End: "outcome",
    });
    const check = graph(undefined, sampleCheck);
    expect(check.nodes.find((n) => n.id === "Same")?.kind).toBe("branch");
  });

  it("keeps each step's activity, name and place in the file", () => {
    expect(graph().nodes[1]).toMatchObject({
      id: "Pick",
      title: "Pick the next task",
      action: "Sample.PickActivity",
      pointer: "/root/activities/1",
    });
  });

  it("draws ports as outcome routes, and the one way on as the next step", () => {
    const from = (id: string) =>
      graph()
        .edges.filter((e) => e.from === id)
        .map((e) => [e.kind, e.label, e.to]);
    expect(from("Pick")).toEqual([
      ["on", "Run", "RunTask"],
      ["on", "Ask", "AskPerson"],
      ["on", "End", "Split"],
    ]);
    expect(from("Begin")).toEqual([["next", undefined, "Pick"]]);
    expect(from("Meet")).toEqual([["next", undefined, "CheckIt"]]);
    expect(from("Split")).toEqual([
      ["on", "docs", "WriteDocs"],
      ["on", "package", "MakePackage"],
    ]);
  });

  it("lets steps repeat: the loop is in the connections", () => {
    const g = graph();
    expect(g.cyclesAllowed).toBe(true);
    expect(g.edges).toContainEqual(expect.objectContaining({ from: "Record", to: "Pick" }));
    expect(reachable(g, catalog).size).toBe(12);
    expect(checkGraph(g, { catalog })).toEqual([]);
  });

  it("ties a sub-flow's range to the step that starts it, and else to the flow", () => {
    expect(graph().calls).toEqual([
      {
        flow: "sample-check",
        range: "^1.0.0",
        nodeId: "CheckIt",
        pointer: "/requires/flows/sample-check",
      },
    ]);
    const g = graph((d) => {
      d.requires.flows = { "sample-check": "~1.0.0", "sample-other": "1.2.3" };
    });
    expect(g.calls[1]).toEqual({
      flow: "sample-other",
      range: "1.2.3",
      pointer: "/requires/flows/sample-other",
    });
  });

  it("does not guess the flow of a step that takes it from a variable", () => {
    const g = graph((d) => {
      const state = step(d, "Report").stateJson as { expression: unknown };
      step(d, "CheckIt").workflowDefinitionId = {
        typeName: "String",
        expression: structuredClone(state.expression),
      };
    });
    const n = g.nodes.find((x) => x.id === "CheckIt");
    expect(n?.kind).toBe("action");
    expect(n?.callee).toBeUndefined();
  });

  describe("starts where Elsa does", () => {
    it("at the activity marked as able to start the flow", () => {
      const g = graph((d) => {
        step(d, "Report").customProperties = { canStartWorkflow: true };
      });
      expect(g.entry).toBe("Report");
    });
    it("else at the first one nothing leads to", () => {
      const g = graph((d) => {
        d.root.activities.reverse();
      });
      expect(g.entry).toBe("Begin");
    });
    it("else at the first one", () => {
      expect(
        graph((d) => {
          d.root.activities = d.root.activities.slice(0, 2);
          d.root.connections = [route(d, "Begin")];
          d.root.connections.push({ source: { activity: "Pick" }, target: { activity: "Begin" } });
        }).entry,
      ).toBe("Begin");
    });
  });

  it("draws an activity the catalog does not know as a plain step", () => {
    const g = graph((d) => {
      step(d, "Split").type = "Elsa.Unheard";
    });
    expect(g.nodes.find((n) => n.id === "Split")?.kind).toBe("action");
  });

  it("never throws on a document that is not a flow", () => {
    for (const doc of [
      {},
      { root: null },
      { root: { activities: [null, 3, {}], connections: [null, {}] } },
    ]) {
      expect(() => toGraph(doc, catalog)).not.toThrow();
    }
  });
});
