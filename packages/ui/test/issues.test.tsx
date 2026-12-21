// @vitest-environment jsdom
import { type FlowGraph, ISSUE_WORDS, type LocatedIssue, RULE_WORDS } from "@flow-editor/core";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssuesPanel } from "../src/components/IssuesPanel.tsx";

const graph = {
  nodes: [{ id: "scan", kind: "action", pointer: "/stages/0" }],
} as unknown as FlowGraph;

const issues: LocatedIssue[] = [
  {
    code: "loosened-floor",
    severity: "error",
    message: "step scan's max_depth is 9, above the code ceiling of 6",
    nodeId: "scan",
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
  it("lists every problem in plain words, with its step and place", () => {
    render(<IssuesPanel issues={issues} graph={graph} stale={false} onPick={() => {}} />);
    expect(screen.getByRole("region", { name: "Problems" })).toBeTruthy();
    const rows = screen.getAllByRole("button", { name: /problem/i });
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain(ISSUE_WORDS["loosened-floor"]);
    expect(rows[0]?.getAttribute("aria-label")).toContain(ISSUE_WORDS["loosened-floor"]);
    expect(rows[0]?.textContent).toMatch(/scan/);
    expect(rows[0]?.textContent).toMatch(/21:22/);
    expect(rows[1]?.textContent).toMatch(/scan/);
    expect(screen.getByTestId("issue-counts").textContent).toMatch(/2 errors.*1 warning/);
  });

  it("shows the codes only under Details", () => {
    const rule: LocatedIssue = {
      ...issues[1]!,
      code: "version-bump",
      rule: "needless-bump",
      detail: "the checker said: same text as 1.0.0",
    };
    render(
      <IssuesPanel issues={[...issues, rule]} graph={graph} stale={false} onPick={() => {}} />,
    );
    const list = screen.getByTestId("issues");
    for (const code of ["loosened-floor", "schema", "engine-too-low", "needless-bump"]) {
      expect(list.textContent).not.toContain(code);
    }
    expect(list.textContent).toContain(RULE_WORDS["needless-bump"]);
    expect(list.textContent).not.toContain("the checker said");
    const details = screen.getByRole("button", { name: "Details" });
    expect(details.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(details);
    expect(details.getAttribute("aria-pressed")).toBe("true");
    expect(list.textContent).toContain("loosened-floor");
    expect(list.textContent).toContain("needless-bump");
    expect(list.textContent).toContain("the checker said: same text as 1.0.0");
  });

  it("picks an issue when clicked", () => {
    const onPick = vi.fn();
    render(<IssuesPanel issues={issues} graph={graph} stale={false} onPick={onPick} />);
    fireEvent.click(screen.getAllByRole("button", { name: /problem/i })[1] as HTMLElement);
    expect(onPick).toHaveBeenCalledWith(issues[1]);
  });

  it("names the playbook an issue is in, when the file holds several", () => {
    const parts = [
      { id: "first-play", title: "", pointer: "/workflows/0" },
      { id: "tenth-play", title: "", pointer: "/workflows/10" },
    ];
    const at = (pointer: string) => ({ ...issues[1]!, pointer });
    render(
      <IssuesPanel
        issues={[at("/workflows/10/stages/0"), at("/workflows/0/title"), at("/version")]}
        graph={graph}
        stale={false}
        parts={parts}
        onPick={() => {}}
      />,
    );
    const rows = screen.getAllByRole("button", { name: /problem/i });
    expect(rows[0]?.textContent).toContain("tenth-play");
    expect(rows[0]?.getAttribute("aria-label")).toContain("in tenth-play");
    expect(rows[1]?.textContent).toContain("first-play");
    expect(rows[2]?.textContent).not.toMatch(/-play/);
  });

  it("says when there is nothing to fix", () => {
    render(<IssuesPanel issues={[]} graph={graph} stale={false} onPick={() => {}} />);
    expect(screen.getByText(/no problems/i)).toBeTruthy();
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
