import { describe, expect, it } from "vitest";
import { MemoryRelease } from "../src/updates/memoryRelease.ts";
import {
  type Clock,
  EVERY_MS,
  noted,
  plain,
  RETRY_MS,
  Updates,
  whyNot,
} from "../src/updates/model.ts";

/** A clock that moves only when told. */
class FakeClock implements Clock {
  at = 1_000_000;
  private timers: { at: number; then: () => void }[] = [];
  now = () => this.at;
  later = (ms: number, then: () => void) => {
    const t = { at: this.at + ms, then };
    this.timers.push(t);
    return () => {
      this.timers = this.timers.filter((x) => x !== t);
    };
  };
  get pending() {
    return this.timers.length;
  }
  async pass(ms: number) {
    this.at += ms;
    const due = this.timers.filter((t) => t.at <= this.at);
    this.timers = this.timers.filter((t) => t.at > this.at);
    for (const t of due) t.then();
    await settle();
  }
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const NEW = { version: "0.2.0", notes: "Made-up notes." };

function setup(seed: ConstructorParameters<typeof MemoryRelease>[0] = {}) {
  const host = new MemoryRelease(seed);
  const clock = new FakeClock();
  const updates = new Updates(host, clock);
  return { host, clock, updates, state: () => updates.get().state };
}

describe("looking for a newer version", () => {
  it("looks when it starts and every few hours, and says when this is the newest", async () => {
    const { host, clock, updates, state } = setup();
    updates.start();
    await settle();
    expect(state()).toEqual({ kind: "current", at: clock.at });
    expect(noted(updates.get())).toBe(false);
    host.latest = NEW;
    await clock.pass(EVERY_MS - 1);
    expect(state().kind).toBe("current");
    await clock.pass(1);
    expect(state()).toEqual({ kind: "ready", release: NEW });
    expect(noted(updates.get())).toBe(true);
    // Once one is ready it stops looking.
    expect(clock.pending).toBe(0);
  });

  it("downloads what it finds, and tells how far it has come", async () => {
    const { updates } = setup({ latest: NEW });
    const seen: unknown[] = [];
    updates.subscribe(() => {
      const s = updates.get().state;
      if (s.kind === "downloading") seen.push(s.percent);
    });
    await updates.check();
    expect(seen).toEqual([null, 0, 40, 100]);
    expect(updates.get().state.kind).toBe("ready");
  });

  it("says a failed check in plain words, with the details behind, and looks again later", async () => {
    const { host, clock, updates, state } = setup();
    host.failNext.check = new Error("error sending request for url (https://github.com/...)");
    updates.start();
    await settle();
    expect(state()).toMatchObject({
      kind: "failed",
      during: "check",
      says: "Could not check for updates. GitHub could not be reached. Check the connection, then try again.",
      details: "error sending request for url (https://github.com/...)",
    });
    host.latest = NEW;
    await clock.pass(EVERY_MS);
    expect(state().kind).toBe("ready");
  });

  it("says a failed download, and tries the download again", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    host.failNext.download = new Error("signature verification failed");
    await updates.check();
    expect(state()).toMatchObject({
      kind: "failed",
      during: "download",
      release: NEW,
      says: "Could not download the update. It was not signed with the editor's key, so it was not installed.",
    });
    await updates.retry();
    expect(state()).toEqual({ kind: "ready", release: NEW });
  });

  it("a check asked for while one is found already changes nothing", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    host.latest = { version: "0.3.0", notes: null };
    await updates.check();
    expect(state()).toEqual({ kind: "ready", release: NEW });
  });
});

describe("restarting into it", () => {
  it("restarts at once when nothing would be lost", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    await updates.restart();
    expect(host.restarts).toBe(1);
    expect(state().kind).toBe("restarting");
  });

  it("never in the middle of unsaved work: it waits, says why, and goes on once it is saved", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    updates.setWork({ unsaved: ["sample.review 1.2.0"], running: null });
    await updates.restart();
    expect(host.restarts).toBe(0);
    expect(state()).toEqual({
      kind: "waiting",
      release: NEW,
      why: ["sample.review 1.2.0 has unsaved changes."],
    });
    expect(noted(updates.get())).toBe(true);
    updates.setWork({ unsaved: [], running: "sample.review" });
    await settle();
    expect(state()).toMatchObject({ why: ["A run of sample.review is going."] });
    updates.setWork({ unsaved: [], running: null });
    await settle();
    expect(host.restarts).toBe(1);
  });

  it("never in the middle of a publish: the host refuses, and it tries again until it may", async () => {
    const { host, clock, updates, state } = setup({ latest: NEW });
    await updates.check();
    host.busy = "a publish is under way";
    await updates.restart();
    expect(state()).toEqual({ kind: "waiting", release: NEW, why: ["A publish is under way."] });
    await clock.pass(RETRY_MS);
    expect(host.restarts).toBe(0);
    host.busy = null;
    await clock.pass(RETRY_MS);
    expect(host.restarts).toBe(1);
  });

  it("the owner can choose not to restart after all", async () => {
    const { host, clock, updates, state } = setup({ latest: NEW });
    await updates.check();
    host.busy = "a publish is under way";
    await updates.restart();
    updates.cancelRestart();
    expect(state()).toEqual({ kind: "ready", release: NEW });
    host.busy = null;
    await clock.pass(RETRY_MS);
    expect(host.restarts).toBe(0);
    updates.setWork({ unsaved: ["sample.review 1.2.0"], running: null });
    updates.setWork({ unsaved: [], running: null });
    await settle();
    expect(host.restarts).toBe(0);
  });

  it("a failed install says so, and can be tried again", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    host.failNext.restart = new Error("Access is denied. (os error 5)");
    await updates.restart();
    expect(state()).toMatchObject({
      kind: "failed",
      during: "restart",
      says: "Could not install the update. The editor may not write where it is installed. Install the new version by hand.",
    });
    await updates.retry();
    expect(host.restarts).toBe(1);
  });

  it("the note can be put away, and comes back when something changes", async () => {
    const { updates } = setup({ latest: NEW });
    await updates.check();
    updates.hide();
    expect(noted(updates.get())).toBe(false);
    updates.setWork({ unsaved: ["sample.review 1.2.0"], running: null });
    await updates.restart();
    expect(noted(updates.get())).toBe(true);
  });
});

describe("in words", () => {
  it("names what would be lost", () => {
    expect(whyNot({ unsaved: [], running: null })).toEqual([]);
    expect(whyNot({ unsaved: ["a 1.0.0", "b 2.0.0", "c 1.1.0"], running: "a" })).toEqual([
      "a 1.0.0, b 2.0.0 and c 1.1.0 have unsaved changes.",
      "A run of a is going.",
    ]);
  });

  it("says anything else it does not know plainly", () => {
    expect(plain("check", new Error("boom")).says).toBe(
      "Could not check for updates. Try again later, or download it from the releases page.",
    );
    expect(plain("check", "Could not fetch a valid release JSON from the remote").details).toBe(
      "Could not fetch a valid release JSON from the remote",
    );
  });
});
