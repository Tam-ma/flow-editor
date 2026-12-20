// @vitest-environment jsdom
import type { FlowGraph, LocatedIssue } from "@flow-editor/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssuesPanel } from "../src/components/IssuesPanel.tsx";

const graph = {
  nodes: [{ id: "find", kind: "action", pointer: "/stages/0" }],
} as unknown as FlowGraph;

const issues: LocatedIssue[] = [
  {
    code: "loosened-floor",
    severity: "error",
    message: "step find's max_depth is 9, above the code ceiling of 6",
    nodeId: "find",
    pointer: "/stages/0/params/max_depth",
    line: 21,
    column: 22,
  },
  {
    code: "schema",
    severity: "error",
    message: 'unknown field "x"',
    pointer: "/stages/0/params",
    line: 12,
    column: 17,
  },
  {
    code: "engine-too-low",
    severity: "warning",
    message: "needs >=2",
    pointer: "",
    line: 1,
    column: 1,
  },
];

afterEach(cleanup);

describe("the issues panel", () => {
  it("lists every issue with its code, step and place", () => {
    render(<IssuesPanel issues={issues} graph={graph} stale={false} onPick={() => {}} />);
    const rows = screen.getAllByRole("button", { name: /issue/i });
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toMatch(/loosened-floor/);
    expect(rows[0]?.textContent).toMatch(/find/);
    expect(rows[0]?.textContent).toMatch(/21:22/);
    expect(rows[1]?.textContent).toMatch(/find/);
    expect(screen.getByTestId("issue-counts").textContent).toMatch(/2 errors.*1 warning/);
  });

  it("picks an issue when clicked", () => {
    const onPick = vi.fn();
    render(<IssuesPanel issues={issues} graph={graph} stale={false} onPick={onPick} />);
    fireEvent.click(screen.getAllByRole("button", { name: /issue/i })[1] as HTMLElement);
    expect(onPick).toHaveBeenCalledWith(issues[1]);
  });

  it("says when there is nothing to fix", () => {
    render(<IssuesPanel issues={[]} graph={graph} stale={false} onPick={() => {}} />);
    expect(screen.getByText(/no issues/i)).toBeTruthy();
    expect(screen.getByTestId("issue-counts").textContent).toMatch(/0 errors/);
  });

  it("says the graph is stale while the text does not parse", () => {
    const parse: LocatedIssue = {
      code: "parse",
      severity: "error",
      message: "not valid JSON",
      offset: 10,
      line: 2,
      column: 3,
    };
    render(<IssuesPanel issues={[parse]} graph={graph} stale onPick={() => {}} />);
    expect(screen.getByText(/last version that parsed/i)).toBeTruthy();
  });
});
