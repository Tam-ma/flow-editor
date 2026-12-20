import type { ActionCatalog, FlowEdge, FlowGraph, FlowNode } from "../src/index.ts";

export const catalog: ActionCatalog = {
  source: "desktop",
  origin: "stub",
  version: "test",
  actions: [
    {
      id: "repos.find",
      title: "Look for repositories",
      level: 0,
      mutating: false,
      inputs: { type: "object" },
      outcomes: ["found", "limited", "failed"],
      floors: [
        { param: "max_depth", max: 6 },
        { param: "max_entries", max: 50000 },
        { param: "deadline_ms", max: 10000, min: 1 },
      ],
    },
    {
      id: "repos.report",
      title: "Report",
      level: 0,
      mutating: false,
      inputs: { type: "object" },
      outcomes: ["changed", "unchanged", "failed"],
      floors: [],
    },
    {
      id: "pr.open",
      title: "Open a pull request",
      level: 50,
      mutating: true,
      inputs: { type: "object" },
      outcomes: ["opened", "failed"],
      floors: [],
      roles: ["developer"],
    },
  ],
  flowFloors: [
    { param: "max_steps", max: 100 },
    { param: "max_iterations", max: 10 },
  ],
};

export function node(id: string, extra: Partial<FlowNode> = {}): FlowNode {
  return { id, kind: "action", action: "repos.find", pointer: `/stages/${id}`, ...extra };
}

export function graph(
  nodes: FlowNode[],
  edges: FlowEdge[],
  extra: Partial<FlowGraph> = {},
): FlowGraph {
  return {
    source: "desktop",
    id: "test.flow",
    version: "1.0.0",
    title: "Test",
    entry: nodes[0]?.id ?? null,
    nodes,
    edges,
    limits: {},
    params: {},
    triggers: ["person-request"],
    expectedOutcomes: [],
    calls: [],
    ...extra,
  };
}

export const next = (from: string, to: string): FlowEdge => ({ from, to, kind: "next" });
