// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssuesPanel } from "../src/components/IssuesPanel.tsx";
import { MessageBar, MessageList } from "../src/components/Messages.tsx";
import type { Message } from "../src/messages.ts";

afterEach(cleanup);

const read = vi.fn();
const close = vi.fn();
const messages: Message[] = [
  {
    key: "published",
    level: "info",
    text: "sample.review 1.2.0 is published",
    testId: "pub",
    action: { label: "Make a new version", run: () => {} },
  },
  {
    key: "save",
    level: "error",
    text: "Not saved: the disk is full",
    testId: "note",
    onClose: close,
  },
  {
    key: "rules",
    level: "warn",
    text: "The rules of this folder cannot be read",
    testId: "rules",
    action: { label: "Read again", run: read },
  },
];

describe("messages", () => {
  it("shows the most serious one above the work, and says how many more there are", () => {
    const onMore = vi.fn();
    render(<MessageBar messages={messages} onMore={onMore} />);
    const bar = screen.getByTestId("note");
    expect(bar.textContent).toContain("Not saved: the disk is full");
    expect(screen.queryByTestId("pub")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "2 more below" }));
    expect(onMore).toHaveBeenCalled();
    fireEvent.click(within(bar).getByRole("button", { name: "Put this message away" }));
    expect(close).toHaveBeenCalled();
  });

  it("says nothing more when there is only one", () => {
    render(<MessageBar messages={[messages[0] as Message]} onMore={() => {}} />);
    expect(screen.getByTestId("pub")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /more below/ })).toBeNull();
  });

  it("puts every problem at the top of the problems list, the most serious first, each with what can be done", () => {
    render(
      <IssuesPanel
        issues={[]}
        graph={null}
        stale={false}
        messages={messages.slice(1).concat(messages[0] as Message)}
        onPick={() => {}}
      />,
    );
    const rows = screen.getAllByTestId(/^(note|rules|pub)$/);
    expect(rows.map((r) => r.dataset.testid)).toEqual(["note", "rules", "pub"]);
    fireEvent.click(within(rows[1] as HTMLElement).getByRole("button", { name: "Read again" }));
    expect(read).toHaveBeenCalled();
  });

  it("has no row of a flow's own that a message says already, and counts it once", () => {
    const rules: Message = {
      key: "contract",
      level: "error",
      text: "Can't read a.json: line 1, column 2 isn't valid JSON.",
      testId: "contract-error",
      covers: "contract",
      action: { label: "Read again", run: read },
    };
    const issue = (code: "contract" | "schema") => ({
      code,
      severity: "error" as const,
      message: code === "contract" ? "Can't read a.json, said twice" : "Owner is missing",
      pointer: "",
      line: 1,
      column: 1,
    });
    render(
      <IssuesPanel
        issues={[issue("contract"), issue("schema")]}
        graph={null}
        stale={false}
        messages={[rules]}
        onPick={() => {}}
      />,
    );
    const panel = screen.getByTestId("issues");
    expect(panel.textContent).not.toContain("said twice");
    expect(panel.textContent).toContain("Owner is missing");
    expect(within(panel).getByTestId("contract-error").textContent).toContain("Can't read a.json");
    expect(screen.getByTestId("issue-counts").textContent).toBe("2 errors · 0 warnings");
  });

  it("does not suppress an independent unknown-feature warning when a schema error is covered", () => {
    const rules: Message = {
      key: "contract",
      level: "error",
      text: "Can't read shared-flow.schema.json: line 1, column 2 isn't valid JSON.",
      testId: "contract-error",
      covers: "contract",
      action: { label: "Read again", run: read },
    };
    render(
      <IssuesPanel
        issues={[
          {
            code: "contract",
            severity: "error",
            message: "Can't read shared-flow.schema.json: line 1, column 2 isn't valid JSON.",
            pointer: "",
            line: 1,
            column: 1,
          },
          {
            code: "contract",
            rule: "unknown-feature",
            severity: "warning",
            message:
              "the Desktop folder lists engine features this editor does not know (future:thing)",
            pointer: "/requires/engine",
            line: 1,
            column: 1,
          },
        ]}
        graph={null}
        stale={false}
        messages={[rules]}
        onPick={() => {}}
      />,
    );
    const panel = screen.getByTestId("issues");
    expect(panel.textContent).toContain("future:thing");
    expect(screen.getByTestId("issue-counts").textContent).toBe("1 error · 1 warning");
  });

  it("with the problems list there, says nothing above the work while the list is seen", () => {
    render(<MessageBar messages={messages} onMore={() => {}} panel="seen" />);
    expect(document.body.textContent).toBe("");
  });

  it("with the problems list scrolled away, says one short line above the work that goes to it", () => {
    const onMore = vi.fn();
    const rules: Message = { ...(messages[2] as Message), brief: "Can't read a.json" };
    render(<MessageBar messages={[rules, messages[0] as Message]} onMore={onMore} panel="away" />);
    const bar = screen.getByTestId("brief");
    expect(bar.querySelector(".message-text")?.textContent).toBe(
      "Can't read a.json · 1 more in Problems",
    );
    expect(within(bar).queryByRole("button", { name: "Read again" })).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Show in Problems" }));
    expect(onMore).toHaveBeenCalled();
  });

  it("with the problems list there, still says a note with nothing to do above the work", () => {
    const ok: Message = { key: "saved", level: "ok", text: "Saved", testId: "ok" };
    render(<MessageBar messages={[ok]} onMore={() => {}} panel="seen" />);
    expect(screen.getByTestId("ok").textContent).toContain("Saved");
  });

  it("counts its rows of messages too, and keeps to its height when there are only those", () => {
    const warn = (n: number): Message => ({ key: `w${n}`, level: "warn", text: `Misplaced ${n}` });
    render(
      <IssuesPanel
        issues={[]}
        graph={null}
        stale={false}
        messages={[
          messages[1] as Message,
          warn(1),
          warn(2),
          warn(3),
          { ...warn(4), level: "error" },
        ]}
        onPick={() => {}}
      />,
    );
    const panel = screen.getByTestId("issues");
    expect(panel.className).toBe("issues messages-only");
    // The first is a row too: nothing above the work says it while the list is there.
    expect(screen.getByTestId("issue-counts").textContent).toBe("2 errors · 3 warnings");
    expect(screen.queryByText("No problems: every check passes.")).toBeNull();
  });

  it("has a list of its own where no flow is open", () => {
    render(<MessageList messages={messages} />);
    expect(screen.getAllByTestId(/^(rules|pub)$/)).toHaveLength(2);
    expect(screen.queryByTestId("note")).toBeNull();
    render(<MessageList messages={messages.slice(0, 1)} />);
    expect(screen.queryAllByTestId("problems-more")).toHaveLength(1);
  });

  it("keeps notes with nothing to do out of the list: they show above the work, when first", () => {
    const ok: Message = { key: "folder", level: "ok", text: "Desktop folder: /x", testId: "ok" };
    const moved: Message = {
      key: "moved",
      level: "info",
      text: "The version is now 1.3.0",
      testId: "moved",
    };
    render(<MessageBar messages={[messages[2] as Message, ok, moved]} onMore={() => {}} />);
    expect(screen.queryByRole("button", { name: /more below/ })).toBeNull();
    render(<MessageList messages={[messages[2] as Message, ok, moved]} />);
    expect(screen.queryByTestId("problems-more")).toBeNull();
    expect(screen.queryByTestId("ok")).toBeNull();
    expect(screen.queryByTestId("moved")).toBeNull();
    cleanup();
    render(<MessageBar messages={[ok]} onMore={() => {}} />);
    expect(screen.getByTestId("ok").textContent).toContain("Desktop folder: /x");
  });
});
