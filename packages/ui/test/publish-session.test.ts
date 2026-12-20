// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemoryHost } from "../src/memoryHost.ts";
import { type PublishSource, useChoices } from "../src/publish/candidates.ts";
import type { PublishRequest } from "../src/publish/host.ts";
import { MemoryPublisher } from "../src/publish/memoryPublisher.ts";
import { EVERY_MS, PublishSession, useProgress } from "../src/publish/session.ts";
import { sourceOf } from "../src/sources.ts";
import { flow, LOCAL, ROOT, seeded } from "./flows-app.tsx";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const version = {
  folder: "local",
  id: "sample.one",
  version: "1.0.1",
  file: "local/sample.one/1.0.1.json",
};
const request: PublishRequest = {
  summary: "folds twice",
  flows: [{ ...version, text: "{}", note: "Folds it twice." }],
};
function session() {
  const host = new MemoryPublisher();
  host.pauseMs = 1;
  const s = new PublishSession(host);
  const state = () => s.getState()?.state;
  const until = (is: string) => waitFor(() => expect(state()?.state).toBe(is));
  return { host, s, state, until, start: () => s.start(ROOT, request, [version]) };
}

describe("a publish", () => {
  it("rests at the question, and goes on after a yes to that one", async () => {
    const { host, s, until, start } = session();
    await start();
    await until("confirm");
    expect(host.calls).not.toContain("confirm 1");
    // Another publish does not take its place.
    await start();
    expect(host.calls.filter((c) => c === "start")).toHaveLength(1);
    await s.confirm();
    await until("opened");
    expect(host.calls).toContain("confirm 1");
    s.clear();
    expect(s.getState()).toBe(null);
  });

  it("asks anew when main moved, and for another account", async () => {
    const { host, s, state, until, start } = session();
    host.moves = true;
    host.switches = "another";
    await start();
    await until("confirm");
    await s.confirm();
    expect(state()).toMatchObject({ state: "confirm", plan: { ask: 2, moved: true } });
    await s.confirm();
    expect(state()).toMatchObject({ plan: { ask: 3, account: "another", was: "someone" } });
    await s.confirm();
    await until("opened");
  });

  it("is cancelled while it still starts, before it has a number", async () => {
    const { host, s, until, start } = session();
    let go = () => {};
    const really = host.start.bind(host);
    host.start = async (checkout, r) => {
      await new Promise<void>((f) => {
        go = f;
      });
      return really(checkout, r);
    };
    const begun = start();
    await s.cancel();
    expect(host.calls).not.toContain("cancel");
    expect(s.getState()?.telling).toBe(true);
    go();
    await begun;
    await until("cancelled");
    expect(host.calls).toContain("cancel");
  });

  it("that left a branch is found again, and finished after another yes", async () => {
    const { host, s, until, start } = session();
    host.leaves = true;
    await start();
    await s.confirm();
    await until("failed");
    const [left] = s.getLeft();
    expect(left?.branch).toBe("flow/local-sample.one-1.0.1");
    // Another editor, with the same notes.
    const next = new PublishSession(host);
    await next.lookForLeft();
    expect(next.getLeft()).toEqual([left]);
    await next.finish(left!, "open");
    expect(next.getState()).toMatchObject({
      versions: [version],
      state: { state: "confirm", plan: { pushed: true } },
    });
    await next.confirm();
    expect(next.getState()?.state.state).toBe("opened");
    expect(next.getLeft()).toEqual([]);
  });

  it("that the host does not take says why", async () => {
    const { host, s, state, start } = session();
    host.start = () => Promise.reject(new Error("choose the flows checkout first"));
    await start();
    expect(state()).toMatchObject({ state: "failed", message: "choose the flows checkout first" });
    expect(s.getState()?.telling).toBe(false);
  });
});

it("asks GitHub again only while something can change", async () => {
  const host = new MemoryPublisher();
  const merged = {
    number: 5,
    state: "MERGED",
    mergedAt: new Date().toISOString(),
    mergeCommit: { oid: "a".repeat(40) },
    files: { nodes: [{ path: version.file }] },
  };
  host.answer = { pullRequests: { nodes: [merged] } };
  host.deployAnswer = { run: { id: 1, run_attempt: 1, status: "in_progress" }, report: null };
  vi.useFakeTimers();
  const { result, unmount } = renderHook(() => useProgress(host, [version], true));
  const asked = () => host.calls.filter((c) => c.startsWith("progress")).length;
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  await pass(0);
  expect(result.current.progress?.pull).toMatchObject({ number: 5, state: "merged" });
  expect(asked()).toBe(1);
  await pass(EVERY_MS.deploying);
  expect(asked()).toBe(2);
  unmount();
  await pass(EVERY_MS.open * 3);
  expect(asked()).toBe(2);
});

describe("the versions to choose from", () => {
  const source = sourceOf("desktop");
  async function choices(host: MemoryHost, unsaved = false) {
    const listing = await host.listFlows("desktop");
    const from: PublishSource = {
      source,
      contract: source.contract!([]),
      listing,
      reader: { host, published: (s, id, v, at) => host.readPublished(s, id, v, at ?? "") },
      unsaved: () => unsaved,
    };
    const { result } = renderHook(() => useChoices(from, "sample.one", "1.0.1"));
    await waitFor(() => expect(result.current).not.toBe(null));
    return result.current!;
  }
  const draft = (id = "sample.one") => flow(id, "1.0.1").replace("List the", "Find the");

  it("are the one that is open and then the other drafts, each checked", async () => {
    const files = {
      [`${LOCAL}/1.0.1.json`]: draft(),
      [`${ROOT}/local/sample.two/1.0.0.json`]: "{",
    };
    const all = await choices(seeded({ files }));
    expect(all.map((c) => c.file)).toEqual([
      "local/sample.one/1.0.1.json",
      "shared/sample.common/1.0.0.json",
      "local/sample.two/1.0.0.json",
    ]);
    expect(all.map((c) => c.problems.length > 0)).toEqual([false, false, true]);
    expect(all[0]?.text).toBe(draft());
  });

  it("are not ready with changes that are not saved, or when nobody can say what is published", async () => {
    const files = { [`${LOCAL}/1.0.1.json`]: draft() };
    const [unsaved] = await choices(seeded({ files }), true);
    expect(unsaved?.problems[0]).toContain("not saved");
    const [unknown] = await choices(seeded({ files, published: null }));
    expect(unknown?.problems[0]).toContain("nobody can say what is published");
  });
});
