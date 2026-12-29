// @vitest-environment jsdom
import type { SourceId } from "@flow-editor/core";
import { LITE_CONTRACT_FILES } from "@flow-editor/source-lite";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
/** What is asked of the host by the number of a publish, and what it says: its own tests ask the same. */
import numbers from "../../../apps/flow-editor/src-tauri/tests/publish/numbers.json" with {
  type: "json",
};
import { HostError } from "../src/host.ts";
import type { MemoryHost } from "../src/memoryHost.ts";
import { type PublishSource, requestOf, useChoices } from "../src/publish/candidates.ts";
import type {
  OpenPoint,
  PublishNote,
  PublishNotes,
  PublishRequest,
  PublishState,
  ReviewFinding,
} from "../src/publish/host.ts";
import { cleanReview, MemoryPublisher, noteOf } from "../src/publish/memoryPublisher.ts";
import { answersOf, withReasons } from "../src/publish/review.ts";
import {
  EVERY_MS,
  LOOK_MS,
  PublishSession,
  useOpenPoints,
  useProgress,
} from "../src/publish/session.ts";
import { type SourceDef, sourceOf } from "../src/sources.ts";
import { flow, LOCAL, ROOT, seeded } from "./flows-app.tsx";

/** The hosts of a test. */
const hosts: MemoryPublisher[] = [];

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  // A publish that a test left goes on looking, also in the time that a later test makes up.
  for (const host of hosts.splice(0)) {
    host.read = () => new Promise(() => {});
    host.unfinished = () => new Promise(() => {});
    host.earlier = () => new Promise(() => {});
  }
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
const NOTE = noteOf({
  branch: "flow/local-sample.one-1.0.1",
  commit: "a",
  files: ["local/sample.one/1.0.1.json"],
});
function session() {
  const host = new MemoryPublisher();
  hosts.push(host);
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
    host.start = async (job, checkout, req) => {
      await new Promise<void>((r) => {
        go = r;
      });
      return start(job, checkout, req);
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

  it("asks anew when main moved", async () => {
    const { host, s, state, until, start } = session();
    host.moves = true;
    await start();
    await until("confirm");
    await s.confirm(YES);
    expect(state()).toMatchObject({ state: "confirm", plan: { ask: 2, moved: true } });
    await s.confirm(YES);
    await until("opened");
  });

  it("is cancelled while it still starts, and a start that comes later does nothing", async () => {
    const { host, s, until, start } = session();
    let go = () => {};
    const really = host.start.bind(host);
    host.start = async (job, checkout, r) => {
      await new Promise<void>((f) => {
        go = f;
      });
      return really(job, checkout, r);
    };
    const begun = start();
    await waitFor(() => expect(s.getState()?.telling).toBe(false));
    await new Promise((f) => setTimeout(f, 5));
    await s.cancel();
    await until("cancelled");
    go();
    await begun;
    expect(host.calls).toEqual(["cancel", "start"]);
    expect(s.getState()?.state.state).toBe("cancelled");
    expect(host.request).toBe(null);
  });

  it("that the host refused ends with a cancel, also when its answer never comes", async () => {
    const { host, s, until, start } = session();
    const really = host.start.bind(host);
    host.start = async () => {
      host.calls.push("refused");
      await new Promise(() => {});
    };
    void start();
    await new Promise((f) => setTimeout(f, 10));
    expect(s.preparing()).toBe(true);
    await s.cancel();
    expect(s.getState()).toMatchObject({ state: { state: "cancelled" }, telling: false });
    expect(s.preparing()).toBe(false);
    // Another one takes its place, and may be stopped for a restart like any other.
    host.start = really;
    await start();
    await until("confirm");
    expect(host.calls).toEqual(["refused", "cancel", "start"]);
  });

  it("that left a note is not started again before that is forgotten, on this computer only", async () => {
    const { host, s, state, until, start } = session();
    host.leaves = true;
    await start();
    await s.confirm(YES);
    await until("failed");
    // Another editor, with the same notes.
    const next = new PublishSession(host);
    await next.refresh();
    expect(next.getLeft()).toMatchObject([{ branch: "flow/local-sample.one-1.0.1", pull: null }]);
    await start();
    expect(state()).toMatchObject({ state: "failed", fate: "held" });
    const [note] = next.getLeft();
    host.keeps = "the folder is read-only";
    const done = vi.fn();
    expect(await next.forget(note!, done)).toBe("the folder is read-only");
    expect(done).not.toHaveBeenCalled();
    expect(next.getLeft()).toEqual([note]);
    host.keeps = null;
    expect(await next.forget(note!, done)).toBe(null);
    expect(done).toHaveBeenCalledOnce();
    expect(next.getLeft()).toEqual([]);
    expect(host.calls.at(-1)).toBe(`forget unfinished ${note!.name} ${note!.mark}`);
    await start();
    await until("confirm");
  });

  it("is asked for again when a look fails, also the first one after the yes", async () => {
    const { host, s, state, until, start } = session();
    await start();
    await until("confirm");
    const read = host.read.bind(host);
    const asked: string[] = [];
    let answers = false;
    host.read = (async (id: string) => {
      asked.push(id);
      if (!answers) throw new Error("no answer");
      return read(id);
    }) as typeof host.read;
    const yes = s.confirm(YES);
    await waitFor(() => expect(s.getState()?.unread).toBe("no answer"));
    // It may have been sent, so this is no end, and never that nothing was opened.
    expect(state()).toEqual({ state: "working", step: "prepare", said: null });
    answers = true;
    await yes;
    await until("opened");
    expect(s.getState()?.unread).toBe(null);
    expect(new Set(asked).size).toBe(1);
    expect(host.calls.filter((c) => c === "start")).toHaveLength(1);
    expect(host.calls.filter((c) => c.startsWith("confirm"))).toHaveLength(1);
  });

  it("that the host knows nothing of any more may have a pull request once there was a yes", async () => {
    const gone = () => Promise.reject(new HostError("missing", "that publish is over"));
    for (const [yes, fate, step] of [
      [false, "not-opened", "tools"],
      [true, "unknown", "prepare"],
    ] as const) {
      const { host, s, state, until, start } = session();
      if (!yes) host.read = gone;
      await start();
      if (yes) {
        await until("confirm");
        host.read = gone;
        await s.confirm(YES);
      }
      const message = "that publish is over";
      expect(state()).toMatchObject({ state: "failed", fate, step, lost: true, message });
    }
    // Also when the answer to the yes itself is what was lost.
    const lost = session();
    await lost.start();
    await lost.until("confirm");
    lost.host.confirm = () => Promise.reject(new Error("no answer"));
    lost.host.read = gone;
    await lost.s.confirm(YES);
    expect(lost.state()).toMatchObject({ state: "failed", fate: "unknown" });
  });

  /** The state that a host is at, for as long as a test wants it there. */
  const at = (host: MemoryPublisher, now: () => PublishState) => {
    host.read = async () => now();
  };

  it("is uncertain when the answer to the yes is lost, until the host says how it stands", async () => {
    // As the window gives it, when the host itself said nothing.
    for (const lost of [new Error("no answer"), new HostError("io", "no answer")]) {
      const { host, s, state, until, start } = session();
      await start();
      await until("confirm");
      const [confirm, read] = [host.confirm.bind(host), host.read.bind(host)];
      host.confirm = async (...yes) => {
        await confirm(...yes);
        throw lost;
      };
      let answers = false;
      host.read = async () => {
        if (!answers) throw new Error("no answer");
        const opened = { state: "opened", pull: { number: 7, url: "" } } as const;
        return { ...opened, contents: "reviewed" };
      };
      const yes = s.confirm(YES);
      await waitFor(() => expect(s.getState()?.unread).toBe("no answer"));
      expect(s.getState()).toMatchObject({ refused: null, sent: true, telling: true });
      // Nothing more is told until then: not a second yes either.
      await s.confirm(YES);
      expect(host.calls.filter((c) => c.startsWith("confirm"))).toHaveLength(1);
      answers = true;
      await yes;
      expect(state()).toMatchObject({ state: "opened", pull: { number: 7 } });
      expect(s.getState()).toMatchObject({ refused: null, unread: null, telling: false });
      host.read = read;
    }
  });

  it("does not ask the same again when the answer to it is lost, until it goes on", async () => {
    for (const lost of [new Error("no answer"), new HostError("io", "no answer")]) {
      for (const how of ["confirm", "review", "cancel"] as const) {
        for (const ends of ["goes on", "refuses", "cancelled"] as const) {
          const { host, s, state, until, start } = session();
          await start();
          await until("confirm");
          const question = state()!;
          let now: PublishState = question;
          at(host, () => now);
          const [yes, cancel] = [vi.fn(async () => {}), vi.fn(async () => {})];
          host.confirm = yes;
          host.review = yes;
          host.cancel = cancel;
          (how === "cancel" ? cancel : yes).mockRejectedValueOnce(lost);
          void (how === "confirm"
            ? s.confirm(YES)
            : how === "review"
              ? s.review("codex")
              : s.cancel());
          // The host has the old question still, and nobody knows whether it was told anything.
          const sent = how === "confirm";
          const stands = () =>
            waitFor(() =>
              expect(s.getState()).toMatchObject({
                state: question,
                unread: "It has not taken the answer yet",
                still: true,
                telling: true,
                sent,
              }),
            );
          await stands();
          const told = yes.mock.calls.length;
          await s.confirm(YES);
          await s.review("codex");
          expect(yes).toHaveBeenCalledTimes(told);
          if (ends === "goes on") now = { state: "working", step: "fetch", said: null };
          else {
            // It can be cancelled all the same, and a refusal of that gives no new yes.
            if (ends === "refuses") {
              cancel.mockRejectedValueOnce(new HostError("busy", "it is too late"));
              void s.cancel();
              await waitFor(() => expect(s.getState()?.refused).toBe("it is too late"));
              if (how === "cancel") {
                // Nothing was answered to that question, so it waits for an answer again.
                await waitFor(() => expect(s.getState()?.telling).toBe(false));
                continue;
              }
              await stands();
            }
            void s.cancel();
            await stands();
            now = { state: "cancelled" };
          }
          await until(now.state);
          expect(s.getState()).toMatchObject({ telling: false, unread: null });
        }
      }
    }
  });

  it("reads the notes again when the host refuses, also to start", async () => {
    const { host, s, until, start } = session();
    await start();
    await until("confirm");
    host.confirm = () => Promise.reject(new HostError("invalid", "no"));
    host.left = [NOTE];
    await s.confirm(YES);
    expect(s.getLeft()).toEqual([NOTE]);
    const other = session();
    other.host.left = [NOTE];
    await other.start();
    expect(other.s.getLeft()).toEqual([NOTE]);
  });

  it("is followed by its own number when only the answer to its start was lost", async () => {
    for (const lost of [new Error("no answer"), new HostError("io", "no answer")]) {
      const { host, s, until, start } = session();
      const really = host.start.bind(host);
      host.start = async (...a) => {
        await really(...a);
        throw lost;
      };
      await start();
      await until("confirm");
      // It can be cancelled like any other.
      await s.cancel();
      await until("cancelled");
      expect(host.calls).toEqual(["start", "cancel"]);
      // The host knows nothing of it: it was not started, and why is said.
      host.start = () => Promise.reject(lost);
      await start();
      expect(s.getState()?.state).toMatchObject({
        state: "failed",
        fate: "not-opened",
        refused: true,
        message: "no answer",
      });
    }
  });

  it("is not told apart by luck: each has a number of its own", async () => {
    const host = new MemoryPublisher();
    const had: string[] = [];
    host.start = async (job) => {
      had.push(job);
      throw new HostError("busy", "something is being published already");
    };
    // Another session for each, as after the window was loaded again.
    for (let i = 0; i < 50; i++) await new PublishSession(host).start(ROOT, request, [version]);
    expect(new Set(had).size).toBe(50);
    expect(had.every((n) => n.length === 36)).toBe(true);
  });

  it("that did not start shows nothing of another that waits at its question", async () => {
    const other = { ...version, id: "sample.two", file: "local/sample.two/1.0.0.json" };
    const theirs = { ...request, flows: request.flows.map((f) => ({ ...f, ...other })) };
    const lost = new HostError("io", "no answer");
    for (const how of ["prepared", "lost", "refused"]) {
      const { host, s, state, start } = session();
      await host.start("5", ROOT, theirs);
      while ((await host.read("5")).state !== "confirm");
      if (how === "lost") host.start = () => Promise.reject(lost);
      if (how === "prepared") {
        // The host is asked nothing at all of one that was never sent to it.
        const read = vi.spyOn(host, "read");
        await s.start(ROOT, Promise.reject(lost), [version]);
        expect(read).not.toHaveBeenCalled();
      } else await start();
      // The host was not even asked for one that could not be prepared.
      expect(host.calls.filter((c) => c === "start")).toHaveLength(how === "refused" ? 2 : 1);
      expect(state()).toMatchObject({ state: "failed", fate: "not-opened", refused: true });
      expect(s.getState()?.versions).toEqual([version]);
      // Neither a yes nor a cancel from here reaches the one that waits.
      await s.confirm(YES);
      await s.cancel();
      expect(host.calls.filter((c) => c !== "start")).toEqual([]);
      expect((await host.read("5")).state).toBe("confirm");
      // Nor does a yes with another number.
      await expect(host.confirm("6", 1, YES)).rejects.toMatchObject({ kind: "missing" });
    }
  });

  it("that is over and closed says nothing of the next one", async () => {
    for (const fails of [false, true]) {
      const { host, s, until, start } = session();
      const usual = host.before;
      host.before = Array(9999).fill({ state: "working", step: "check", said: null });
      const begun = start();
      await until("working");
      await waitFor(() => expect(s.preparing()).toBe(false));
      // The answer to its cancel takes long, and it is over before that comes.
      const cancel = host.cancel.bind(host);
      let answer = () => {};
      host.cancel = async (job) => {
        await cancel(job);
        await new Promise<void>((f) => {
          answer = f;
        });
        if (fails) throw new HostError("busy", "it cannot be stopped any more");
      };
      const told = s.cancel();
      await until("cancelled");
      await begun;
      s.clear();
      host.cancel = cancel;
      host.before = usual;
      await start();
      await until("confirm");
      host.confirm = () => new Promise(() => {});
      void s.confirm(YES);
      answer();
      await told;
      expect(s.getState()).toMatchObject({ telling: true, sent: true, refused: null });
    }
  });

  it("reads what must be fixed once a publish it doesn't follow is over, also when looks overlap", async () => {
    const { host, s } = session();
    const looks: ((busy: boolean) => void)[] = [];
    host.unfinished = () =>
      new Promise((done) => looks.push((busy) => done({ busy, sure: true, notes: [] })));
    const answer = async (at: number, busy: boolean) => {
      await waitFor(() => expect(looks.length).toBeGreaterThan(at));
      await act(async () => looks[at]?.(busy));
    };
    renderHook(() => useOpenPoints(s));
    const points = vi.spyOn(host, "openPoints");
    void s.refresh();
    await answer(0, true);
    expect(s.goesOn()).toBe(true);
    // The person comes back while the next look is on its way: nobody knows how far it is.
    await waitFor(() => expect(looks.length).toBe(2));
    void s.refresh();
    await answer(1, true);
    expect(s.goesOn()).toBe(false);
    expect(points).not.toHaveBeenCalled();
    await answer(2, false);
    await waitFor(() => expect(points).toHaveBeenCalledOnce());
  });

  it("reads what is to be fixed again when it hears for the first time that none goes on", async () => {
    const { host, s } = session();
    const point = { file: "a.json", place: "", message: "fix this" } as OpenPoint;
    const points = vi.spyOn(host, "openPoints").mockResolvedValue([point]);
    let answer = (_: PublishNotes) => {};
    host.unfinished = () => new Promise((done) => (answer = done));
    renderHook(() => useOpenPoints(s));
    void s.refresh();
    await waitFor(() => expect(s.getPoints().all).toEqual([point]));
    // The publish that fixed it ended after they were read, and before the host was at none.
    points.mockResolvedValue([]);
    await act(async () => answer({ busy: false, sure: true, notes: [] }));
    await waitFor(() => expect(s.getPoints().all).toEqual([]));
    expect(points).toHaveBeenCalledTimes(2);
  });

  it("is no longer listed once its note was forgotten, whatever the list says or doesn't", async () => {
    const other = { ...NOTE, id: "b", name: "b", publish: "b" };
    for (const how of ["fails", "is slow", "is older"] as const) {
      const { host, s } = session();
      host.left = [NOTE, other];
      await s.refresh();
      // One that was asked for before tells what was there then.
      let answer = (_: PublishNotes) => {};
      const list = host.unfinished.bind(host);
      if (how === "is older") {
        host.unfinished = () =>
          new Promise((f) => {
            answer = f;
          });
        void s.refresh();
        host.unfinished = () => Promise.reject(new Error("no answer"));
      } else if (how === "fails") host.unfinished = () => Promise.reject(new Error("no answer"));
      else
        host.unfinished = () =>
          new Promise((f) => {
            answer = f;
          });
      // What was asked for before this, and is answered, is told first.
      await new Promise((f) => setTimeout(f, 1));
      /** What is listed at the moment when it is said to be gone. */
      const seen: PublishNote[][] = [];
      s.subscribe(() => seen.push(s.getLeft()));
      const done = vi.fn();
      expect(await s.forget(NOTE, done)).toBe(null);
      expect(done).toHaveBeenCalledOnce();
      expect(s.getLeft(), how).toEqual([other]);
      expect(seen[0]).toEqual([other]);
      // Only what was asked for before still has it.
      answer({ busy: false, sure: true, notes: how === "is older" ? [NOTE, other] : [other] });
      await new Promise((f) => setTimeout(f, 5));
      expect(s.getLeft(), how).toEqual([other]);
      // Another note in its place is another one.
      const next = { ...NOTE, mark: "another mark" };
      host.unfinished = list;
      host.left = [next, other];
      await s.refresh();
      host.unfinished = () => Promise.reject(new Error("no answer"));
      host.forget = async () => {};
      await s.forget(NOTE, done);
      expect(s.getLeft(), how).toEqual([next, other]);
    }
  });

  it("is told of when the window was loaded again, until it is over", async () => {
    const { host, until, start, s } = session();
    host.leaves = true;
    await start();
    await until("confirm");
    const id = s.getState()?.id ?? "";
    await host.confirm(id, 1, YES);
    // The host goes on, and the new window knows no publish.
    const next = new PublishSession(host);
    const list = host.unfinished.bind(host);
    // The first look gets no answer, which is not the same as nothing.
    host.unfinished = () => Promise.reject(new Error("no answer"));
    await next.refresh();
    host.unfinished = list;
    await waitFor(() => expect(next.goesOn()).toBe(true));
    expect(next.getState()).toBe(null);
    // Nor does a look in between that fails say that it is over.
    host.unfinished = () => Promise.reject(new Error("no answer"));
    await new Promise((f) => setTimeout(f, 5));
    expect(next.goesOn()).toBe(true);
    host.unfinished = list;
    // GitHub's answer was lost.
    await host.read(id);
    await waitFor(() => expect(next.goesOn()).toBe(false));
    expect(next.getLeft()).toHaveLength(1);
    // Then nothing is asked any more.
    const looks = vi.fn(list);
    host.unfinished = looks;
    await new Promise((f) => setTimeout(f, 10));
    expect(looks).not.toHaveBeenCalled();
  });

  it("has its note listed also when the notes could not be read at its end", async () => {
    const { host, s, until, start } = session();
    await s.refresh();
    host.leaves = true;
    await start();
    await until("confirm");
    const list = host.unfinished.bind(host);
    let fails = 0;
    host.unfinished = () => {
      fails++;
      host.unfinished = list;
      return Promise.reject(new Error("no answer"));
    };
    await s.confirm(YES);
    await until("failed");
    await waitFor(() => expect(s.getLeft()).toHaveLength(1));
    expect(fails).toBe(1);
  });

  it("is given up at once, also when the notes are never read", async () => {
    const { host, s, until, start } = session();
    await start();
    await until("confirm");
    host.unfinished = () => new Promise(() => {});
    await s.giveUp();
    expect(s.getState()).toBe(null);
  });

  const never = () => new Promise<void>(() => {});
  const opened = {
    state: "opened",
    pull: { number: 7, url: "" },
    contents: "reviewed",
  } as const;

  it("is read on while the answer to the yes never comes, and that is sent once", async () => {
    const { host, s, state, until, start } = session();
    await start();
    await until("confirm");
    const question = state()!;
    let now = question;
    at(host, () => now);
    const confirm = vi.fn(never);
    host.confirm = confirm;
    const yes = s.confirm(YES);
    // The host still has the old question: that is no new one, and it is said that nobody knows.
    await waitFor(() => expect(s.getState()?.unread).toBe("It has not taken the answer yet"));
    expect(s.getState()).toMatchObject({ sent: true, telling: true });
    await s.confirm(YES);
    expect(confirm).toHaveBeenCalledOnce();
    now = { state: "working", step: "open", said: null };
    await until("working");
    expect(s.getState()).toMatchObject({ sent: true, telling: false, unread: null });
    now = opened;
    await yes;
    expect(state()).toEqual(opened);
    s.clear();
    expect(s.getState()).toBe(null);
  });

  it("can be cancelled while the host stays at a question that was answered", async () => {
    for (const how of ["confirm", "review"] as const) {
      const { host, s, state, until, start } = session();
      await start();
      await until("confirm");
      const question = state()!;
      let now: PublishState = question;
      at(host, () => now);
      host[how] = never;
      void (how === "confirm" ? s.confirm(YES) : s.review("codex"));
      const cancel = vi.fn<(job: string) => Promise<void>>(never);
      host.cancel = cancel;
      // Not before the host was seen to stay there.
      await s.cancel();
      expect(cancel).not.toHaveBeenCalled();
      const sent = how === "confirm";
      const still = () =>
        waitFor(() => expect(s.getState()).toMatchObject({ still: true, telling: true, sent }));
      await still();
      // The first cancel is lost too, and the host refuses the second one.
      void s.cancel();
      expect(s.getState()).toMatchObject({ still: false, telling: true, sent });
      await still();
      cancel.mockRejectedValueOnce(new HostError("busy", "it is too late"));
      void s.cancel();
      await waitFor(() => expect(s.getState()?.refused).toBe("it is too late"));
      await still();
      // It takes the third one, and is seen at the question once more: that is not asked again.
      cancel.mockResolvedValueOnce();
      void s.cancel();
      await still();
      expect(state()).toEqual(question);
      expect(cancel).toHaveBeenCalledTimes(3);
      now = { state: "cancelled" };
      await until("cancelled");
      expect(s.getState()).toMatchObject({ still: false, telling: false });
    }
  });

  it("answers to its number as the host does", async () => {
    const { host } = session();
    const kinds: string[] = [];
    const until = async (id: string, over: boolean) => {
      for (;;) {
        const { state } = await host.read(id);
        if (state === "confirm" ? !over : state !== "working") return;
      }
    };
    const plain = { ...request, flows: [{ ...request.flows[0]!, version: "1.0.2" }] };
    const does: Record<string, (id: string) => Promise<unknown>> = {
      start: (id) => host.start(id, ROOT, plain),
      cancel: (id) => host.cancel(id),
      ask: (id) => until(id, false),
      end: (id) => until(id, true),
      yes: (id) => host.confirm(id, 1, YES),
      read: (id) => host.read(id),
    };
    for (const [what, id] of numbers) {
      kinds.push(
        await does[what!]!(id!).then(
          () => "ok",
          (e) => (e as HostError).kind,
        ),
      );
    }
    expect(numbers.map(([what, id], i) => [what, id, kinds[i]])).toEqual(numbers);
  });

  it("ends when it is cancelled once more, after a cancel before its start whose answer was lost", async () => {
    const { host, s, until, start } = session();
    // The host never gets the start, or refused it, and its answer never comes.
    host.start = () => new Promise(() => {});
    void start();
    await new Promise((f) => setTimeout(f, 10));
    const cancel = host.cancel.bind(host);
    host.cancel = async (job) => {
      await cancel(job);
      host.cancel = cancel;
      throw new HostError("io", "no answer");
    };
    void s.cancel();
    await waitFor(() => expect(s.getState()?.still).toBe(true));
    await s.cancel();
    await until("cancelled");
    expect(s.getState()).toMatchObject({ telling: false, refused: null });
    expect(host.calls).toEqual(["cancel", "cancel"]);
  });

  it("can be cancelled again when a cancel was lost before the question", async () => {
    const { host, s, state, until, start } = session();
    await start();
    await until("confirm");
    const question = state()!;
    // Another one, which is checked for a while.
    await s.cancel();
    await until("cancelled");
    let now: PublishState = { state: "working", step: "check", said: null };
    at(host, () => now);
    void start();
    await until("working");
    const cancel = vi.fn<(job: string) => Promise<void>>(never);
    host.cancel = cancel;
    const still = (is: string) =>
      waitFor(() =>
        expect(s.getState()).toMatchObject({ still: true, telling: true, state: { state: is } }),
      );
    void s.cancel();
    expect(s.getState()).toMatchObject({ still: false, telling: true });
    // It goes on, and may be told again.
    await still("working");
    void s.cancel();
    await still("working");
    expect(cancel).toHaveBeenCalledTimes(2);
    // It asks: there is no yes while a cancel may be on its way, and one more cancel.
    now = question;
    await still("confirm");
    const confirm = vi.fn(never);
    host.confirm = confirm;
    await s.confirm(YES);
    expect(confirm).not.toHaveBeenCalled();
    cancel.mockImplementationOnce(async () => {
      now = { state: "cancelled" };
    });
    await s.cancel();
    await until("cancelled");
    expect(cancel).toHaveBeenCalledTimes(3);
    expect(s.getState()).toMatchObject({ still: false, telling: false });
  });

  it("offers to cancel again only after a look that began later", async () => {
    const { host, s, until, start } = session();
    const checking: PublishState = { state: "working", step: "check", said: null };
    at(host, () => checking);
    void start();
    await until("working");
    // A look is on its way when it is cancelled, and says how it was before.
    const answers: ((state: PublishState) => void)[] = [];
    const read = vi.fn(() => new Promise<PublishState>((r) => answers.push(r)));
    host.read = read;
    await waitFor(() => expect(read).toHaveBeenCalled());
    host.cancel = vi.fn(never);
    void s.cancel();
    host.read = () => new Promise(() => {});
    for (const answer of answers) answer(checking);
    await new Promise((r) => setTimeout(r, 20));
    expect(s.getState()).toMatchObject({ still: false, telling: true });
  });

  it("is still followed when its start comes after a cancel that was lost", async () => {
    const missing = new HostError("missing", "that publish is over");
    for (const how of ["silent", "failed"]) {
      for (const end of ["asks", "refused", "cancelled"]) {
        const { host, s, state, until, start } = session();
        const [read, cancel] = [host.read.bind(host), host.cancel.bind(host)];
        const begin = host.start.bind(host);
        let go = () => {};
        host.start = async (...a) => {
          await new Promise<void>((f) => (go = f));
          if (end === "refused") throw new HostError("invalid", "no");
          await begin(...a);
        };
        const looks = vi.fn(async (id: string) => {
          if (!host.calls.includes("start")) throw missing;
          return read(id);
        });
        host.read = looks as typeof host.read;
        const begun = start();
        await waitFor(() => expect(looks).toHaveBeenCalled());
        host.cancel = how === "silent" ? never : () => Promise.reject(new Error("no answer"));
        void s.cancel();
        // Nobody knows whether it begins, so this is no end, and it can be cancelled once more.
        await waitFor(() => expect(s.getState()).toMatchObject({ still: true }));
        const before = looks.mock.calls.length;
        await waitFor(() => expect(looks.mock.calls.length).toBeGreaterThan(before + 3));
        expect(state()).toMatchObject({ state: "working" });
        if (end === "cancelled") {
          host.cancel = cancel;
          await s.cancel();
          await until("cancelled");
          go();
          await begun;
          expect(host.request).toBe(null);
        } else {
          go();
          if (end === "asks") await until("confirm");
          else {
            await until("failed");
            await begun;
            expect(state()).toMatchObject({ refused: true, message: "no", fate: "not-opened" });
            expect(s.getState()).toMatchObject({ telling: false, still: false });
          }
        }
      }
    }
  });

  it("is not over by a look from before its late start", async () => {
    const { host, s, state, until, start } = session();
    const [read, begin] = [host.read.bind(host), host.start.bind(host)];
    let go = () => {};
    host.start = async (...a) => {
      await new Promise<void>((f) => (go = f));
      await begin(...a);
    };
    const looks: (() => void)[] = [];
    host.read = () =>
      new Promise((_, no) => looks.push(() => no(new HostError("missing", "not known"))));
    void start();
    await waitFor(() => expect(looks.length).toBe(1));
    host.cancel = never;
    void s.cancel();
    await waitFor(() => expect(looks.length).toBe(2));
    go();
    await waitFor(() => expect(host.calls).toContain("start"));
    await new Promise((r) => setTimeout(r, 5));
    host.read = read;
    looks[1]!();
    await until("confirm");
    expect(state()).toMatchObject({ state: "confirm" });
  });

  it("is not given up a second time by an answer that comes late", async () => {
    const { host, s, until, start } = session();
    await start();
    await until("confirm");
    const cancel = host.cancel.bind(host);
    let answer = () => {};
    host.cancel = () => new Promise<void>((f) => (answer = f));
    const first = s.giveUp();
    await waitFor(() => expect(s.getState()?.still).toBe(true));
    host.cancel = cancel;
    expect(await s.giveUp()).toBe(true);
    answer();
    expect(await first).toBe(false);
  });

  it("does not take the offer to cancel again back while it goes on", async () => {
    const { host, s, until, start } = session();
    at(host, () => ({ state: "working", step: "check", said: null }));
    void start();
    await until("working");
    // The looks of the start go on until those of the cancel begin.
    host.pauseMs = 5;
    host.cancel = vi.fn(never);
    const seen: (boolean | undefined)[] = [];
    void s.cancel();
    s.subscribe(() => seen.push(s.getState()?.still));
    await waitFor(() => expect(seen.length).toBeGreaterThan(8));
    expect(seen.slice(seen.indexOf(true))).not.toContain(false);
  });

  it("does not ask again when the host is seen at its question right after a cancel", async () => {
    const { host, s, state, until, start } = session();
    await start();
    await until("confirm");
    const question = state()!;
    const next: PublishState[] = [question];
    at(host, () => next.shift() ?? { state: "cancelled" });
    host.cancel = async () => {};
    const seen: unknown[] = [];
    s.subscribe(() => seen.push([state()?.state, s.getState()?.telling]));
    await s.cancel();
    expect(state()).toEqual({ state: "cancelled" });
    expect(seen).not.toContainEqual(["confirm", false]);
  });

  it("asks a new question all the same when the answer to the last one never comes", async () => {
    for (const how of ["confirm", "review"] as const) {
      const { host, s, state, until, start } = session();
      await start();
      await until("confirm");
      const old = state();
      if (old?.state !== "confirm") throw new Error();
      host[how] = never;
      at(host, () => ({ ...old, plan: { ...old.plan, ask: 2 } }));
      await (how === "confirm" ? s.confirm(YES) : s.review("codex"));
      expect(state()).toMatchObject({ plan: { ask: 2 } });
      expect(s.getState()).toMatchObject({ telling: false, sent: false });
    }
  });

  it("says nothing of an answer that comes after the host has gone on", async () => {
    for (const fails of [false, true]) {
      const { host, s, state, until, start } = session();
      await start();
      await until("confirm");
      let answer = () => {};
      host.confirm = () =>
        new Promise((f, no) => {
          answer = () => (fails ? no(new HostError("invalid", "late")) : f());
        });
      at(host, () => opened);
      await s.confirm(YES);
      const seen: unknown[] = [];
      s.subscribe(() => seen.push(state()));
      answer();
      await new Promise((f) => setTimeout(f, 5));
      expect(seen.filter((now) => now !== state())).toEqual([]);
      expect(state()).toEqual(opened);
      expect(s.getState()?.refused).toBe(null);
    }
  });

  it("is looked at once when its start is answered, and shows what that look said", async () => {
    const { host, state, start } = session();
    host.pauseMs = 60_000;
    host.before = [{ state: "working", step: "check", said: "at it" }];
    void start();
    await waitFor(() => expect(state()).toMatchObject({ step: "check", said: "at it" }));
  });

  it("is seen to have started, or to be cancelled, when the answer to that never comes", async () => {
    const { host, s, until, start } = session();
    const [begin, cancel] = [host.start.bind(host), host.cancel.bind(host)];
    let starts = () => {};
    host.start = async (...a) => {
      await new Promise<void>((f) => {
        starts = f;
      });
      await begin(...a);
      await never();
    };
    const begun = start();
    // That the host does not know it yet is no end.
    await new Promise((f) => setTimeout(f, 10));
    expect(s.getState()?.state.state).toBe("working");
    expect(s.preparing()).toBe(true);
    starts();
    await begun;
    await until("confirm");
    expect(s.preparing()).toBe(false);
    host.cancel = async (job) => {
      await cancel(job);
      await never();
    };
    await s.cancel();
    expect(s.getState()?.state.state).toBe("cancelled");
  });

  it("is cancelled at once while its request is still made, and then never sent", async () => {
    const { host, s, state } = session();
    let made = (_: PublishRequest) => {};
    const begun = s.start(ROOT, new Promise<PublishRequest>((f) => (made = f)), [version]);
    await s.cancel();
    expect(state()).toEqual({ state: "cancelled" });
    s.clear();
    made(request);
    await begun;
    expect(s.getState()).toBe(null);
    expect(host.calls).toEqual([]);
  });

  it("is looked at again when a look is never answered", async () => {
    const { host, s, until, start } = session();
    const read = host.read.bind(host);
    host.read = never as unknown as typeof host.read;
    vi.useFakeTimers();
    void start();
    await vi.advanceTimersByTimeAsync(LOOK_MS + 1);
    expect(s.getState()?.unread).toBe("It does not answer");
    host.read = read;
    await vi.advanceTimersByTimeAsync(LOOK_MS + 10);
    vi.useRealTimers();
    await until("confirm");
  });

  it("asks for the notes again when that is never answered, and an overtaken answer goes", async () => {
    const { host, s } = session();
    const answers: ((all: PublishNotes) => void)[] = [];
    host.unfinished = () => new Promise((f) => answers.push(f));
    vi.useFakeTimers();
    // A publish goes on that this window does not know.
    void s.refresh();
    answers[0]?.({ busy: true, sure: true, notes: [] });
    await vi.advanceTimersByTimeAsync(1);
    expect(s.goesOn()).toBe(true);
    expect(answers).toHaveLength(2);
    // The next answer is lost. Nothing more is asked while it may still come.
    await vi.advanceTimersByTimeAsync(LOOK_MS - 10);
    expect(answers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(20);
    expect(answers).toHaveLength(3);
    answers[2]?.({ busy: false, sure: true, notes: [NOTE] });
    await vi.advanceTimersByTimeAsync(0);
    expect([s.goesOn(), s.getLeft()]).toEqual([false, [NOTE]]);
    // It comes after all, and says how it was before.
    answers[1]?.({ busy: true, sure: true, notes: [] });
    await vi.advanceTimersByTimeAsync(LOOK_MS);
    expect([s.goesOn(), s.getLeft()]).toEqual([false, [NOTE]]);
    expect(answers).toHaveLength(3);
  });

  it("asks again when a reading is lost, also when the host was idle before", async () => {
    for (const lost of ["fails", "is never answered"] as const) {
      const { host, s } = session();
      const list = host.unfinished.bind(host);
      vi.useFakeTimers();
      await s.refresh();
      expect(s.goesOn()).toBe(false);
      host.left = [NOTE];
      host.unfinished =
        lost === "fails"
          ? () => Promise.reject(new Error("no answer"))
          : () => new Promise(() => {});
      void s.refresh();
      await vi.advanceTimersByTimeAsync(0);
      const looks = vi.fn(list);
      host.unfinished = looks;
      await vi.advanceTimersByTimeAsync(LOOK_MS + 10);
      expect(s.getLeft(), lost).toEqual([NOTE]);
      // Then it is known, and nothing more is asked.
      await vi.advanceTimersByTimeAsync(LOOK_MS);
      expect(looks, lost).toHaveBeenCalledOnce();
      vi.useRealTimers();
    }
  });

  it("has its notes and its state listed while earlier ones are never read", async () => {
    const { host, s } = session();
    host.left = [NOTE, { ...NOTE, place: "publishes", id: "p", name: "p" }];
    const earlier = host.earlier.bind(host);
    host.earlier = () => new Promise(() => {});
    vi.useFakeTimers();
    void s.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect([s.goesOn(), s.getLeft()]).toEqual([false, [NOTE]]);
    // Those are asked for again on their own.
    host.earlier = earlier;
    const looks = vi.spyOn(host, "unfinished");
    await vi.advanceTimersByTimeAsync(LOOK_MS + 10);
    expect(s.getLeft()).toEqual(host.left);
    expect(looks).not.toHaveBeenCalled();
  });

  it("takes an answer that is slow each time", async () => {
    const { host, s } = session();
    host.unfinished = () =>
      new Promise((f) => {
        setTimeout(() => f({ busy: true, sure: true, notes: [NOTE] }), 1.5 * LOOK_MS);
      });
    vi.useFakeTimers();
    // Whoever waits for the list goes on after a while.
    const waits = s.refresh();
    await vi.advanceTimersByTimeAsync(LOOK_MS + 1);
    await waits;
    expect(s.getLeft()).toEqual([]);
    await vi.advanceTimersByTimeAsync(LOOK_MS);
    expect([s.goesOn(), s.getLeft()]).toEqual([true, [NOTE]]);
  });

  it("reads the notes again when something changed while they were read", async () => {
    const { host, s, until, start } = session();
    const late: ((left: PublishNotes) => void)[] = [];
    const really = host.unfinished.bind(host);
    const slow = () => {
      host.unfinished = () => new Promise((f) => late.push(f));
      const looked = s.refresh();
      host.unfinished = really;
      return looked;
    };
    // A note is forgotten meanwhile.
    host.left = [NOTE];
    const before = slow();
    expect(await s.forget(NOTE, () => {})).toBe(null);
    late[0]?.({ busy: false, sure: true, notes: [NOTE] });
    await before;
    expect(s.getLeft()).toEqual([]);
    // A publish ends meanwhile, with a note.
    host.leaves = true;
    await start();
    await until("confirm");
    const during = slow();
    await s.confirm(YES);
    await until("failed");
    late[1]?.({ busy: false, sure: true, notes: [] });
    await during;
    expect(s.getLeft()).toHaveLength(1);
  });

  it("does not take a late answer for the one to a later request", async () => {
    const { host, s } = session();
    const answers: ((left: PublishNotes) => void)[] = [];
    host.unfinished = () => new Promise((f) => answers.push(f));
    vi.useFakeTimers();
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
    void s.refresh();
    // It is asked for again once that is lost: a publish has left a note since.
    await wait(LOOK_MS / 2);
    void s.refresh();
    await wait(LOOK_MS / 2 + 1);
    expect(answers).toHaveLength(2);
    // The first answer comes late, and the second one never.
    answers[0]?.({ busy: false, sure: true, notes: [] });
    await wait(LOOK_MS + 10);
    expect(answers).toHaveLength(3);
    answers[2]?.({ busy: false, sure: true, notes: [NOTE] });
    await wait(LOOK_MS + 10);
    expect(s.getLeft()).toEqual([NOTE]);
    // Then nothing is asked any more.
    expect(answers).toHaveLength(3);
  });

  it("reads on while a note can't be read and may be written over just now", async () => {
    const { host, s } = session();
    // The note has two names for a moment, and one of them can't be told yet.
    const held = { ...NOTE, id: "held", broken: "unread" as const, mark: null };
    host.left = [NOTE, held];
    host.sure = false;
    await s.refresh();
    expect(s.getLeft()).toEqual([NOTE, held]);
    host.sure = true;
    host.left = [NOTE];
    await waitFor(() => expect(s.getLeft()).toEqual([NOTE]));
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

  it("has its reasons shown in the text, and only in the block at its end", () => {
    const mark = "<!-- tamma-flow-review -->";
    const body = `"reason": "" ${mark}\n{ "reason": "", "reason": null, "reason": "" }`;
    expect(withReasons(body, [' Say "$&" @you. ', ""])).toBe(
      `"reason": "" ${mark}\n{ "reason": "Say \\"$\\u0026\\" \\u0040you.", "reason": null, "reason": "" }`,
    );
    expect(withReasons('"reason": ""', ["x"])).toBe('"reason": ""');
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
  await pass(EVERY_MS);
  expect(asked()).toBe(2);
  unmount();
  await pass(EVERY_MS * 9);
  expect(asked()).toBe(2);
});

it("follows no pull request, and asks nothing by itself when GitHub did not answer", async () => {
  const host = new MemoryPublisher();
  const pull = { number: 5, state: "OPEN", files: { nodes: [{ path: version.file }] } };
  vi.useFakeTimers();
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const asked = () => host.calls.filter((c) => c.startsWith("progress")).length;
  // GitHub gives no history of main for the file.
  host.answer = { open: { nodes: [pull] } };
  const { result, unmount } = renderHook(() => useProgress(host, [version], true));
  await pass(0);
  expect(result.current.progress?.pull?.number).toBe(5);
  await pass(3600_000);
  expect(asked()).toBe(1);
  await act(async () => result.current.again());
  expect(asked()).toBe(2);
  await pass(3600_000);
  expect(asked()).toBe(2);
  unmount();
  // Nothing is known of a commit either when it doesn't answer.
  host.answer = null;
  const progress = host.progress.bind(host);
  host.progress = async (...what) => {
    await progress(...what);
    throw new Error("no answer");
  };
  const failing = renderHook(() => useProgress(host, [version], true));
  await pass(3600_000);
  expect(failing.result.current.error).toBe("no answer");
  expect(asked()).toBe(3);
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
