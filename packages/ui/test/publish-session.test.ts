// @vitest-environment jsdom
import type { SourceId } from "@flow-editor/core";
import { LITE_CONTRACT_FILES } from "@flow-editor/source-lite";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostError } from "../src/host.ts";
import type { MemoryHost } from "../src/memoryHost.ts";
import { type PublishSource, requestOf, useChoices } from "../src/publish/candidates.ts";
import type {
  MergeStage,
  PublishPlan,
  PublishRequest,
  ReviewFinding,
} from "../src/publish/host.ts";
import { cleanReview, MemoryPublisher } from "../src/publish/memoryPublisher.ts";
import { answersOf } from "../src/publish/review.ts";
import { EVERY_MS, PublishSession, useMerges, useProgress } from "../src/publish/session.ts";
import { type SourceDef, sourceOf } from "../src/sources.ts";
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
  flows: [{ ...version, text: "{}", note: "Folds it twice.", changes: [] }],
  reference: [],
};
const YES = { kept: [] };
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
    await s.confirm(YES);
    await until("opened");
    expect(host.calls).toContain("confirm 1");
    s.clear();
    expect(s.getState()).toBe(null);
  });

  it("is being prepared from the yes until the host has it, or says no", async () => {
    const { host, s, until } = session();
    const told = vi.fn();
    s.subscribe(told);
    // The draft's save and checks, before the request is made.
    const done = s.prepare();
    expect(s.preparing()).toBe(true);
    let go: (() => void) | null = null;
    const start = host.start.bind(host);
    host.start = async (checkout, req) => {
      await new Promise<void>((r) => {
        go = r;
      });
      return start(checkout, req);
    };
    const started = s.start(ROOT, request, [version]);
    done();
    // Asked for, and the host has no number for it yet.
    await waitFor(() => expect(go).not.toBe(null));
    expect(s.preparing()).toBe(true);
    go!();
    await until("confirm");
    expect(s.preparing()).toBe(false);
    expect(told).toHaveBeenCalled();
    await s.cancel();
    await started;
    // Refused by the host: no longer prepared either.
    s.clear();
    host.start = async () => {
      throw new Error("no");
    };
    await s.start(ROOT, request, [version]);
    expect(s.preparing()).toBe(false);
    // Let go twice, counted once.
    const twice = s.prepare();
    twice();
    twice();
    expect(s.preparing()).toBe(false);
  });

  it("asks anew when main moved, and for another account", async () => {
    const { host, s, state, until, start } = session();
    host.moves = true;
    host.switches = "another";
    await start();
    await until("confirm");
    await s.confirm(YES);
    expect(state()).toMatchObject({ state: "confirm", plan: { ask: 2, moved: true } });
    await s.confirm(YES);
    expect(state()).toMatchObject({
      plan: { ask: 3, account: "another", was: "sample-publisher" },
    });
    await s.confirm(YES);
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

  it("that left a branch is found again, and is only cleared up, with no question", async () => {
    const { host, s, state, until, start } = session();
    host.leaves = true;
    host.unasked = true;
    await start();
    await s.confirm(YES);
    await until("failed");
    const [left] = s.getLeft();
    expect(left?.branch).toBe("flow/local-sample.one-1.0.1");
    // Another editor, with the same notes.
    const next = new PublishSession(host);
    await next.lookForLeft();
    expect(next.getLeft()).toEqual([left]);
    await next.finish(left!);
    expect(next.getState()).toMatchObject({
      versions: [version],
      state: { state: "settled", how: "taken-back" },
    });
    expect(next.getLeft()).toEqual([]);
    // This window still shows it, and finds out.
    await s.finish(left!);
    expect(state()).toMatchObject({ state: "settled", how: "already" });
    expect(s.getLeft()).toEqual([]);
  });

  it("is asked for again when a look fails, also the first one after the yes", async () => {
    const { host, s, state, until, start } = session();
    await start();
    await until("confirm");
    const read = host.read.bind(host);
    const asked: number[] = [];
    let answers = false;
    host.read = (async (id: number) => {
      asked.push(id);
      if (!answers) throw new Error("no answer");
      return read();
    }) as typeof host.read;
    const yes = s.confirm(YES);
    await waitFor(() => expect(s.getState()?.unread).toBe("no answer"));
    // It may have been sent, so this is no end, and never that nothing was opened.
    expect(state()).toEqual({ state: "working", step: "push", said: null });
    answers = true;
    await yes;
    await until("opened");
    expect(s.getState()?.unread).toBe(null);
    expect(new Set(asked)).toEqual(new Set([1]));
    expect(host.calls.filter((c) => c === "start")).toHaveLength(1);
    expect(host.calls.filter((c) => c.startsWith("confirm"))).toHaveLength(1);
  });

  it("that the host knows nothing of any more may have a pull request once there was a yes", async () => {
    const gone = () => Promise.reject(new HostError("missing", "that publish is over"));
    for (const [yes, fate] of [
      [false, "not-opened"],
      [true, "unknown"],
    ] as const) {
      const { host, s, state, until, start } = session();
      if (!yes) host.read = gone;
      await start();
      if (yes) {
        await until("confirm");
        host.read = gone;
        await s.confirm(YES);
      }
      expect(state()).toMatchObject({ state: "failed", fate, message: "that publish is over" });
    }
    // Also when the answer to the yes itself is what was lost.
    const lost = session();
    await lost.start();
    await lost.until("confirm");
    lost.host.confirm = () => Promise.reject(new Error("no answer"));
    lost.host.read = gone;
    await lost.s.confirm(YES);
    expect(lost.state()).toMatchObject({ state: "failed", fate: "unknown" });
    // What an earlier publish left may have one, until GitHub is asked.
    const { host, s, state } = session();
    host.finish = () => Promise.reject(new Error("sign in first"));
    await s.finish({ commit: "a", files: [version.file] } as PublishPlan);
    expect(state()).toMatchObject({ state: "failed", fate: "unknown" });
  });

  it("reads again what was left, and what goes on, when the host refuses", async () => {
    const { host, s, until, start } = session();
    await start();
    await until("confirm");
    host.confirm = () => Promise.reject(new Error("no"));
    host.left = [{ commit: "b", files: [version.file] } as PublishPlan];
    const looks = host.looks;
    await s.confirm(YES);
    expect(s.getLeft()).toBe(host.left);
    expect(host.looks).toBeGreaterThan(looks);
    host.left = [];
    host.tellMerge = () => Promise.reject(new Error("no"));
    expect(await s.tellMerge(7, "stop")).toBe("no");
    expect(s.getLeft()).toEqual([]);
  });

  it("that the host does not take says why", async () => {
    const { host, s, state, start } = session();
    host.start = () => Promise.reject(new Error("choose the flows folder first"));
    await start();
    expect(state()).toMatchObject({ state: "failed", message: "choose the flows folder first" });
    expect(s.getState()?.telling).toBe(false);
  });
});

describe("a review", () => {
  const finding = (severity: ReviewFinding["severity"], earlier = false): ReviewFinding => ({
    file: version.file,
    pointer: "/steps/0",
    severity,
    message: "It finds nothing.",
    change: "Set the limit to 10.",
    earlier,
  });

  it("holds the publish until each thing to fix has a reason, and no note does", async () => {
    const { host, s, state, until, start } = session();
    const findings = [finding("note"), finding("must_fix"), finding("must_fix", true)];
    host.found = { ...cleanReview(), findings };
    await start();
    await until("confirm");
    await s.confirm(YES);
    expect(s.getState()?.refused).toContain("why");
    expect(state()?.state).toBe("confirm");
    const answers = (...reasons: [number, string][]) => answersOf(host.found, new Map(reasons));
    expect(answers([1, "Meant."])).toBe(null);
    expect(answers([1, "Meant."], [2, "  "])).toBe(null);
    const all = answers([1, " Meant. "], [2, "Later."], [0, ""]);
    expect(all).toEqual({
      kept: [
        { finding: 1, reason: "Meant." },
        { finding: 2, reason: "Later." },
      ],
    });
    await s.confirm(all!);
    await until("opened");
    expect(host.answers).toEqual(all);
  });

  it("that there is none of is not sent, whatever is said, but reviewed by another agent", async () => {
    const { host, s, state, until, start } = session();
    host.found = { ...cleanReview(), agent: null, name: null, model: null, why: "not signed in" };
    await start();
    await until("confirm");
    expect(answersOf(host.found, new Map([[0, "Urgent."]]))).toBe(null);
    await s.confirm(YES);
    expect(s.getState()?.refused).toBeTruthy();
    expect(state()?.state).toBe("confirm");
    host.found = cleanReview("codex");
    await s.review("codex");
    await until("confirm");
    expect(host.calls).toContain("review 1 codex");
    expect(state()).toMatchObject({ plan: { ask: 2, review: { agent: "codex", why: null } } });
    expect((await host.agents()).filter((a) => a.chosen).map((a) => a.id)).toEqual(["codex"]);
    // What is not asked for is not told.
    expect(answersOf(host.found, new Map([[0, "x"]]))).toEqual(YES);
    await s.confirm(YES);
    await until("opened");
  });
});

describe("a merge", () => {
  async function opened(stages: MemoryPublisher["stages"]) {
    const all = session();
    all.host.stages = stages;
    await all.start();
    await all.until("confirm");
    await all.s.confirm(YES);
    await all.until("opened");
    return all;
  }
  const waiting: MergeStage = { stage: "waiting", why: "a check", blocked: false, checks: [] };

  it("is followed until it is there, also after the window was closed", async () => {
    const { host, s } = await opened([waiting, waiting, { ...waiting, blocked: true }]);
    expect(s.getMerges()).toMatchObject([{ pull: 7, stage: "waiting" }]);
    host.stages.push({ stage: "merged", merged: "c".repeat(40) });
    // Another editor, with the same records.
    const next = new PublishSession(host);
    const { result, unmount } = renderHook(() => useMerges(next));
    await waitFor(() => expect(result.current[0]?.stage).toBe("merged"));
    const asked = host.looks;
    await act(() => new Promise((f) => setTimeout(f, host.pauseMs * 5)));
    expect(host.looks).toBe(asked);
    unmount();
    expect(await next.tellMerge(7, "forget")).toBe(null);
    expect(next.getMerges()).toEqual([]);
  });

  it("is seen as another editor left it, when the person comes back to the window", async () => {
    const { host, s } = await opened([waiting]);
    const next = new PublishSession(host);
    const here = renderHook(() => useMerges(s));
    const there = renderHook(() => useMerges(next));
    const stage = (of: typeof here) => of.result.current[0]?.stage;
    await act(() => s.tellMerge(7, "stop").then(() => {}));
    await waitFor(() => expect([stage(here), stage(there)]).toEqual(["stopped", "stopped"]));
    await act(() => s.tellMerge(7, "resume").then(() => {}));
    expect([stage(here), stage(there)]).toEqual(["waiting", "stopped"]);
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(stage(there)).toBe("waiting"));
    here.unmount();
    there.unmount();
  });

  it("is watched no more, and again when told", async () => {
    const { s } = await opened([waiting]);
    expect(await s.tellMerge(7, "stop")).toBe(null);
    expect(s.getMerges()).toMatchObject([{ stage: "stopped", again: true }]);
    expect(await s.tellMerge(7, "resume")).toBe(null);
    expect(s.getMerges()).toMatchObject([{ stage: "waiting" }]);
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

  it("say in words what changed since the version that is published", async () => {
    const files = { [`${LOCAL}/1.0.1.json`]: draft() };
    const [changed, first] = await choices(seeded({ files }));
    expect(changed?.changes).toHaveLength(1);
    expect(changed?.changes[0]).toContain("Find the");
    // There is nothing before the first one.
    expect(first?.changes).toEqual([]);
  });

  it("go out with the schema and the parts of the catalog that they name, and no other file", async () => {
    const files = { [`${LOCAL}/1.0.1.json`]: draft() };
    const host = seeded({ files });
    const [choice] = await choices(host);
    const entry = (id: string) => ({ id, title: id });
    const present = (name: string, value: unknown) =>
      ({ state: "present", name, text: JSON.stringify(value) }) as const;
    const ask = (source: SourceId | SourceDef, texts: string[]) =>
      requestOf(
        host,
        typeof source === "string" ? sourceOf(source) : source,
        "finds it",
        texts.map((text) => ({ ...choice!, text, note: "Finds." })),
      );
    host.readContract = async () => [
      present("shared-flow.schema.json", { title: "one" }),
      present("flow-definition.v2.schema.json", { title: "two" }),
      present("flow-catalog.v1.json", {
        version: "1",
        actions: [entry("a.used"), entry("a.other")],
      }),
    ];
    const one = '{"steps":[{"action":"a.used"}]}';
    const request = await ask("desktop", [one]);
    const { folder: _, problems: __, title: ___, ...sent } = choice!;
    expect(request).toEqual({
      summary: "finds it",
      flows: [{ ...sent, text: one, note: "Finds." }],
      reference: [
        ["shared-flow.schema.json", '{"title":"one"}'],
        ["flow-catalog.v1.json", '{"version":"1","actions":[{"id":"a.used","title":"a.used"}]}'],
      ],
    });
    // Each format has its own schema.
    const names = async (source: SourceId, texts: string[]) =>
      (await ask(source, texts)).reference.map(([name]) => name);
    expect(await names("desktop", ['{"format":2}'])).toEqual([
      "flow-definition.v2.schema.json",
      "flow-catalog.v1.json",
    ]);
    expect(await names("desktop", ['{"format":2}', one])).toHaveLength(3);

    // Lite's checkout has many more files: none of them says anything of the pack.
    const [schema, catalog, ...rest] = LITE_CONTRACT_FILES;
    host.readContract = async () => [
      present(schema, {}),
      present(catalog, { actions: [entry("git_action")], tiers: ["fast"] }),
      ...rest.map((name) => present(name, {})),
      ...Array.from({ length: 1000 }, (_, i) => present(`deploy/lite/releases/0.${i}.0.json`, {})),
    ];
    expect((await ask("lite", ["{}"])).reference).toEqual([
      [schema, "{}"],
      [catalog, '{"actions":[],"tiers":["fast"]}'],
    ]);
    // One that cannot be read, or is not there, is the bundled copy that the checks used too.
    const bundled = (name: string) => {
      const f = sourceOf("lite").bundled.find((b) => b.name === name);
      return f?.state === "present" ? (JSON.parse(f.text) as Record<string, unknown>) : undefined;
    };
    expect(bundled(schema)).toBeDefined();
    const pack = '{"workflows":[{"stages":[{"tier":"fast"}]}]}';
    const named = (await ask("lite", [pack])).reference;
    host.readContract = async () => [
      { state: "present", name: catalog, text: "{" },
      { state: "missing", name: schema },
    ];
    const both = (await ask("lite", [pack])).reference;
    expect(both.map(([name]) => name)).toEqual([`bundled/${schema}`, `bundled/${catalog}`]);
    expect(JSON.parse(both[0]![1])).toEqual(bundled(schema));
    // Only what the flows name of the bundled catalog, as of a checkout's.
    const cut = JSON.parse(both[1]![1]) as { actions?: unknown[] };
    expect(cut.actions?.length ?? 0).toBeLessThan(
      (bundled(catalog)?.actions as unknown[] | undefined)?.length ?? 1,
    );
    expect(named).toHaveLength(2);
    // Without a checkout of the source, the same.
    host.readContract = async () => {
      throw new HostError("not-a-checkout", "choose a lite checkout first");
    };
    expect((await ask("lite", [pack])).reference.map(([name]) => name)).toEqual([
      `bundled/${schema}`,
      `bundled/${catalog}`,
    ]);
    // A source that has no copy of its own refuses, and says why.
    const bare = { ...sourceOf("lite"), bundled: [] };
    await expect(ask(bare, [pack])).rejects.toThrow(
      "The review needs Lite's schema and catalog, and neither the Lite folder on this computer nor the editor has them",
    );
    // Lite and Brain take both copies, or none: a checkout's own schema without its catalog is
    // not what the checks used, so the review gets the bundled pair too.
    host.readContract = async () => [
      present(schema, { title: "own" }),
      { state: "missing", name: catalog },
    ];
    expect((await ask("lite", [pack])).reference.map(([name]) => name)).toEqual([
      `bundled/${schema}`,
      `bundled/${catalog}`,
    ]);
    // Desktop takes each file where it is.
    host.readContract = async () => [
      present("shared-flow.schema.json", { title: "own" }),
      { state: "missing", name: "flow-catalog.v1.json" },
    ];
    expect(await names("desktop", [one])).toEqual([
      "shared-flow.schema.json",
      "bundled/flow-catalog.v1.json",
    ]);
    // Any other failure to read stops it.
    host.readContract = async () => {
      throw new HostError("io", "disk on fire");
    };
    await expect(ask("lite", [pack])).rejects.toThrow("disk on fire");
  });

  it("are not ready with changes that are not saved, or when nobody can say what is published", async () => {
    const files = { [`${LOCAL}/1.0.1.json`]: draft() };
    const [unsaved] = await choices(seeded({ files }), true);
    expect(unsaved?.problems[0]).toContain("not saved");
    const [unknown] = await choices(seeded({ files, published: null }));
    expect(unknown?.problems[0]).toContain("nobody can say what is published");
  });
});
