// @vitest-environment jsdom
/** What holds a restart into a new version besides unsaved flows, and the note on the warning. */
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LateText } from "../src/components/controls.tsx";
import { MemoryRunner } from "../src/run/memoryRunner.ts";
import { RunSession } from "../src/run/session.ts";
import { typing, useTyping } from "../src/typing.ts";
import { MemoryRelease } from "../src/updates/memoryRelease.ts";
import { useRelease } from "../src/updates/useRelease.ts";

afterEach(cleanup);
const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));
const idle = () => ({ unsaved: [], running: null });
const quiet = () => () => {};

/** Three boxes of two kinds being typed in, and one not. */
function Typing() {
  useTyping(true, "The rollback's changelog note");
  useTyping(true);
  useTyping(true);
  useTyping(false, "Never this");
  return null;
}

describe("text typed and not written yet", () => {
  it("is known from the first key to when it is written, or the box goes", () => {
    let value = "before";
    const box = () => (
      <LateText
        id="note"
        label="Note"
        value={value}
        wrong={() => undefined}
        onCommit={(t) => {
          value = t;
        }}
      />
    );
    const { rerender, unmount } = render(box());
    expect(typing()).toEqual([]);
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "after" } });
    expect(typing()).toEqual(["A box you are typing in"]);
    fireEvent.blur(screen.getByLabelText("Note"));
    rerender(box());
    expect(value).toBe("after");
    expect(typing()).toEqual([]);
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "again" } });
    expect(typing()).toEqual(["A box you are typing in"]);
    unmount();
    expect(typing()).toEqual([]);
  });

  it("is said by what it is, once for each kind", () => {
    const { unmount } = render(<Typing />);
    expect(typing().sort()).toEqual(["A box you are typing in", "The rollback's changelog note"]);
    unmount();
    expect(typing()).toEqual([]);
  });
});

describe("stand-in results", () => {
  it("are unsaved from when they are given until they are saved to a file or read from one", async () => {
    const runner = new MemoryRunner();
    const session = new RunSession(runner);
    expect(session.unsavedStandIns()).toEqual([]);
    session.setStandIn("sample.review", "scan", { results: { every: {} } });
    expect(session.unsavedStandIns()).toEqual(["sample.review"]);
    await session.saveStandIns("sample.review");
    expect(session.unsavedStandIns()).toEqual([]);
    session.setDraft("sample.review", "scan", 0, "{ not json");
    expect(session.unsavedStandIns()).toEqual(["sample.review"]);
    session.setDraft("sample.review", "scan", 0, null);
    expect(session.unsavedStandIns()).toEqual([]);
    session.setStandIn("sample.review", "scan", null);
    expect(session.unsavedStandIns()).toEqual(["sample.review"]);
    runner.next.standIns = {
      path: "/made-up/sample.review-stand-ins.json",
      text: (runner.saved.get("sample.review-stand-ins.json") as string) ?? "",
    };
    await session.loadStandIns("sample.review");
    expect(session.unsavedStandIns()).toEqual([]);
  });

  it("none given is nothing to save", () => {
    const session = new RunSession(new MemoryRunner());
    session.setStandIn("sample.review", "scan", { results: { every: {} } });
    session.setStandIn("sample.review", "scan", null);
    expect(session.unsavedStandIns()).toEqual([]);
  });
});

describe("the note on the system's warning", () => {
  it("is marked as seen when it shows, not when it is closed: it never comes back by itself", async () => {
    const host = new MemoryRelease({ firstRun: true, installed: true });
    const { result, unmount } = renderHook(() => useRelease(host, idle, quiet));
    await settle();
    expect(result.current.warning).toBe("first");
    expect(await host.firstRun()).toBe(false);
    unmount();
    const again = renderHook(() => useRelease(host, idle, quiet));
    await settle();
    expect(again.result.current.warning).toBeNull();
  });

  it("shows even when the mark cannot be written, and tries again when it is closed", async () => {
    const host = new MemoryRelease({ firstRun: true, installed: true });
    host.failNext.saw = new Error("Read-only file system (os error 30)");
    const { result } = renderHook(() => useRelease(host, idle, quiet));
    await settle();
    expect(result.current.warning).toBe("first");
    expect(await host.firstRun()).toBe(true);
    act(() => result.current.closeWarning());
    await settle();
    expect(result.current.warning).toBeNull();
    expect(await host.firstRun()).toBe(false);
  });

  it("opened again from Settings › About, it is the same note and marks nothing", async () => {
    const host = new MemoryRelease({ firstRun: false, installed: true });
    const { result } = renderHook(() => useRelease(host, idle, quiet));
    await settle();
    expect(result.current.warning).toBeNull();
    act(() => result.current.showWarning());
    expect(result.current.warning).toBe("asked");
    act(() => result.current.closeWarning());
    expect(result.current.warning).toBeNull();
    expect(host.saws).toBe(0);
  });
});
