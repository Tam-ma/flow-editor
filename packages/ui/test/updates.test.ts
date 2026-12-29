import { describe, expect, it } from "vitest";
import { HostError } from "../src/host.ts";
import { MemoryRelease } from "../src/updates/memoryRelease.ts";
import {
  type Clock,
  EVERY_MS,
  noted,
  POINTS_MS,
  plain,
  RELEASE_MS,
  RETRY_MS,
  Updates,
  type Work,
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
  /** What the page is doing, as it is read when the editor is about to restart. */
  const page: { work: Work; frozen: number; log: string[]; onFreeze?: () => void } = {
    work: { unsaved: [], running: null },
    frozen: 0,
    log: [],
  };
  updates.page({
    work: () => page.work,
    freeze: () => {
      page.frozen++;
      page.log.push("freeze");
      page.onFreeze?.();
      return () => {
        page.frozen--;
        page.log.push("unfreeze");
      };
    },
  });
  return { host, clock, updates, page, state: () => updates.get().state };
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
    // It goes on looking, for a newer one may come out before the restart.
    expect(clock.pending).toBe(1);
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

  it("put away with Later, it goes on looking, and a newer one takes the place of the one ready", async () => {
    const { host, clock, updates, state } = setup({ latest: NEW });
    updates.start();
    await settle();
    updates.hide();
    await clock.pass(EVERY_MS);
    expect(state()).toEqual({ kind: "ready", release: NEW });
    expect(host.checks).toBe(2);
    const newer = { version: "0.3.0", notes: null };
    host.latest = newer;
    await clock.pass(EVERY_MS);
    expect(state()).toEqual({ kind: "ready", release: newer });
    expect(noted(updates.get())).toBe(true);
    await updates.restart();
    expect(host.restarted).toEqual(["0.3.0"]);
  });

  it("asks once before what must still be fixed is forgotten, and again when that is more", async () => {
    const { host, clock, updates, state } = setup({ latest: NEW });
    await updates.check();
    const point = (message: string) => ({
      file: "local/sample.one/1.0.1.json",
      place: null,
      message,
    });
    let open = [point("It is short.")];
    const asked: string[][] = [];
    let goes = true;
    updates.page({
      work: () => ({ unsaved: [], running: null }),
      freeze: () => () => {},
      open: async () => open,
      leave: async (points) => {
        asked.push(points?.map((p) => p.message) ?? ["unread"]);
        return goes;
      },
    });
    // A publish is under way in the host: it waits, and tries again without a word.
    const reserve = host.reserve;
    host.reserve = async () => {
      throw new HostError("busy", "a publish is under way");
    };
    await updates.restart();
    expect(state().kind).toBe("waiting");
    await clock.pass(RETRY_MS);
    expect(asked).toEqual([["It is short."]]);
    // Called off and asked for again, it is said again.
    updates.cancelRestart();
    await updates.restart();
    expect(asked.splice(1)).toEqual([["It is short."]]);
    // That publish found something more: the person goes back.
    open = [...open, point("It is odd.")];
    goes = false;
    await clock.pass(RETRY_MS);
    expect(asked[1]).toEqual(["It is short.", "It is odd."]);
    expect(state()).toEqual({ kind: "ready", release: NEW });
    // Asked for anew, it is said anew.
    host.reserve = reserve;
    goes = true;
    await updates.restart();
    expect(asked.length).toBe(3);
    expect(host.restarted).toEqual(["0.2.0"]);
  });

  it("says what a review found while the person was asked, or while the host was", async () => {
    const { host, updates } = setup({ latest: NEW });
    await updates.check();
    const point = (place: string) => ({ file: "a.json", place, message: "It is short." });
    let open = [point("/title")];
    const asked: string[][] = [];
    updates.page({
      work: () => ({ unsaved: [], running: null }),
      freeze: () => () => {},
      open: async () => open,
      leave: async (points) => {
        asked.push(points?.map((p) => p.place ?? "") ?? ["unread"]);
        // The same words at another place are another point.
        if (asked.length === 1) open = [...open, point("/steps/0")];
        return true;
      },
    });
    const reserve = host.reserve.bind(host);
    let holds = 0;
    host.reserve = async (token) => {
      const ready = await reserve(token);
      // The review ended right before the hold.
      if (++holds === 2) open = [...open, point("/steps/1")];
      return ready;
    };
    await updates.restart();
    const [a, b, c] = ["/title", "/steps/0", "/steps/1"];
    expect(asked).toEqual([[a], [a, b], [a, b, c]]);
    expect([host.restarted, holds]).toEqual([["0.2.0"], 3]);
  });

  it("does not hang or fail when what must still be fixed can't be read", async () => {
    for (const never of [true, false]) {
      for (const goes of [false, true]) {
        const { host, clock, updates, state } = setup({ latest: NEW });
        await updates.check();
        const asked: unknown[] = [];
        updates.page({
          work: () => ({ unsaved: [], running: null }),
          freeze: () => () => {},
          open: () => (never ? new Promise(() => {}) : Promise.reject(new Error("no"))),
          leave: async (points) => {
            asked.push(points);
            return goes;
          },
        });
        const ended = updates.restart();
        // It is read before the question, and once more after the hold.
        for (let i = 0; i < 2; i++) {
          await settle();
          await clock.pass(POINTS_MS);
        }
        await ended;
        expect(asked).toEqual([null]);
        expect(host.restarted).toEqual(goes ? ["0.2.0"] : []);
        if (!goes) expect(state()).toEqual({ kind: "ready", release: NEW });
      }
    }
  });

  /** A restart whose readings of the open points go as `reads` says, over and over. */
  async function readings(reads: string[], answers: boolean[]) {
    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    const point = (message: string) => ({ file: "a.json", place: null, message });
    const asked: (string[] | null)[] = [];
    let [n, holds, held] = [0, 0, false];
    const { reserve, unreserve } = host;
    host.reserve = async (token) => {
      // Without an end it would go round for good.
      if (++holds > 10) throw new Error("it reserves for ever");
      held = true;
      return reserve.call(host, token);
    };
    host.unreserve = (token) => {
      held = false;
      return unreserve.call(host, token);
    };
    updates.page({
      work: () => ({ unsaved: [], running: null }),
      freeze: () => () => {},
      open: async () => {
        const read = reads[n++ % reads.length];
        if (read === "fails") throw new Error("no");
        return read ? [point(read)] : [];
      },
      leave: async (points) => {
        // Nothing of the host is held while the person thinks.
        expect(held).toBe(false);
        asked.push(points?.map((p) => p.message) ?? null);
        return answers.shift() ?? false;
      },
    });
    await updates.restart();
    return { asked, holds, restarted: host.restarted.length, state: state().kind, held };
  }

  it("asks about the reading after the hold when only that one fails, each time", async () => {
    // Without an end to it, the person would never be asked.
    expect(await readings(["", "fails"], [true])).toMatchObject({
      asked: [null],
      holds: 2,
      restarted: 1,
    });
    const stays = { asked: [null], holds: 1, restarted: 0, state: "ready", held: false };
    expect(await readings(["", "fails"], [false])).toEqual(stays);
    // The other way round, and with none that works.
    for (const reads of [["fails", ""], ["fails"]])
      expect(await readings(reads, [true])).toMatchObject({ asked: [null], restarted: 1 });
  });

  it("asks about just what the reading after the hold found, also when the next has it no more", async () => {
    expect(await readings(["", "It is odd."], [true])).toMatchObject({
      asked: [["It is odd."]],
      holds: 2,
      restarted: 1,
    });
    // What is known by then is asked once, whatever comes in turn.
    expect(await readings(["It is short.", "fails"], [true, true])).toMatchObject({
      asked: [["It is short."], null],
      restarted: 1,
    });
  });

  it("a newer one that fails to download leaves the one ready as it was", async () => {
    const { host, clock, updates, state } = setup({ latest: NEW });
    updates.start();
    await settle();
    host.latest = { version: "0.3.0", notes: null };
    host.failNext.download = new Error("error sending request");
    await clock.pass(EVERY_MS);
    expect(state()).toEqual({ kind: "ready", release: NEW });
    await updates.restart();
    expect(host.restarted).toEqual(["0.2.0"]);
    expect(clock.pending).toBe(0);
  });

  it("a build that is not installed does not look, and says so", async () => {
    const { host, clock, updates, state } = setup({ latest: NEW, installed: false });
    updates.start();
    await settle();
    expect(state()).toEqual({ kind: "off" });
    await updates.check();
    await clock.pass(EVERY_MS);
    expect(host.checks).toBe(0);
  });
});

describe("restarting into it", () => {
  it("restarts at once when nothing would be lost: the host holds its work, then the page is frozen and read again", async () => {
    const { host, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    page.onFreeze = () => page.log.push(`frozen, host ${host.reserved ? "held" : "free"}`);
    await updates.restart();
    expect(host.restarts).toBe(1);
    expect(state().kind).toBe("restarting");
    // Frozen once the host holds, and never unfrozen: the editor ends.
    expect(page.log).toEqual(["freeze", "frozen, host held"]);
    expect(page.frozen).toBe(1);
  });

  it("asks the host only with the token of its hold and the word that nothing is unsaved", async () => {
    const { host, updates } = setup({ latest: NEW });
    await updates.check();
    await expect(host.restart("made-up", NEW.version, true)).rejects.toThrow(
      "no restart was asked for",
    );
    await host.reserve("mine");
    await expect(host.restart("mine", NEW.version, false)).rejects.toMatchObject({ kind: "busy" });
    expect(host.reserved).toBeNull();
    expect(host.restarts).toBe(0);
    await updates.restart();
    expect(host.restarts).toBe(1);
  });

  it("what is typed and not written yet, or stand-ins not saved, holds the restart too", async () => {
    const { host, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    page.work = {
      unsaved: [],
      running: null,
      typing: ["The rollback's changelog note"],
      standIns: ["sample.review"],
    };
    await updates.restart();
    expect(host.restarts).toBe(0);
    expect(state()).toMatchObject({
      kind: "waiting",
      why: [
        "The rollback's changelog note has text that is not written yet.",
        "The stand-in results of sample.review are not saved.",
      ],
    });
    // The page was read as it is now, without freezing it or asking the host.
    expect(page.log).toEqual([]);
    expect(host.reserved).toBeNull();
  });

  it("work that comes while the host is asked is found once the page is frozen: it lets go and waits", async () => {
    const { host, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    // Leaving the box being typed in writes it: the flow is unsaved now.
    page.onFreeze = () => {
      page.work = { unsaved: ["sample.review 1.2.0"], running: null };
    };
    await updates.restart();
    expect(host.restarts).toBe(0);
    expect(host.reserved).toBeNull();
    expect(page.log).toEqual(["freeze", "unfreeze"]);
    expect(state()).toMatchObject({
      kind: "waiting",
      why: ["sample.review 1.2.0 has unsaved changes."],
    });
  });

  it("never in the middle of unsaved work: it waits, says why, and goes on once it is saved", async () => {
    const { host, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    page.work = { unsaved: ["sample.review 1.2.0"], running: null };
    updates.setWork(page.work);
    await updates.restart();
    expect(host.restarts).toBe(0);
    expect(state()).toEqual({
      kind: "waiting",
      release: NEW,
      why: ["sample.review 1.2.0 has unsaved changes."],
    });
    expect(noted(updates.get())).toBe(true);
    page.work = { unsaved: [], running: "sample.review" };
    updates.setWork(page.work);
    await settle();
    expect(state()).toMatchObject({ why: ["A run of sample.review is going."] });
    page.work = { unsaved: [], running: null };
    updates.setWork(page.work);
    await settle();
    expect(host.restarts).toBe(1);
  });

  it("goes on once a save lands, and once a publish being prepared is the host's", async () => {
    const { host, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    page.work = { unsaved: [], running: null, saving: ["sample.review 1.2.0"], publishing: true };
    updates.setWork(page.work);
    await updates.restart();
    expect(state()).toMatchObject({
      kind: "waiting",
      why: ["sample.review 1.2.0 is still being saved.", "A publish is being prepared."],
    });
    page.work = { unsaved: [], running: null, saving: [], publishing: true };
    updates.setWork(page.work);
    await settle();
    expect(state()).toMatchObject({ why: ["A publish is being prepared."] });
    page.work = { unsaved: [], running: null, saving: [], publishing: false };
    updates.setWork(page.work);
    await settle();
    expect(host.restarts).toBe(1);
  });

  it("retries immediately when a save starts during reserve() and finishes during unreserve()", async () => {
    const { host, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    let releaseReserve!: () => void;
    let releaseUnreserve!: () => void;
    let reserveCount = 0;
    const origReserve = host.reserve.bind(host);
    const origUnreserve = host.unreserve.bind(host);
    host.reserve = async (token) => {
      reserveCount++;
      if (reserveCount === 1) {
        await new Promise<void>((r) => {
          releaseReserve = r;
        });
      }
      return origReserve(token);
    };
    host.unreserve = async (token: string) => {
      await new Promise<void>((r) => {
        releaseUnreserve = r;
      });
      return origUnreserve(token);
    };

    const restarting = updates.restart();
    await settle();
    // Save starts while reserve() is in flight.
    page.work = { unsaved: [], running: null, saving: ["sample.review 1.2.0"] };
    updates.setWork(page.work);
    releaseReserve();
    await settle();
    // Save finishes while unreserve() is in flight.
    page.work = { unsaved: [], running: null, saving: [] };
    updates.setWork(page.work);
    releaseUnreserve();
    await restarting;

    expect(host.restarts).toBe(1);
    expect(state().kind).toBe("restarting");
  });

  it("retries when publish preparation starts during reserve() and finishes during unreserve()", async () => {
    const { host, clock, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    let releaseReserve!: () => void;
    let releaseUnreserve!: () => void;
    let reserveCount = 0;
    const origReserve = host.reserve.bind(host);
    const origUnreserve = host.unreserve.bind(host);
    host.reserve = async (token) => {
      reserveCount++;
      if (reserveCount === 1) {
        await new Promise<void>((r) => {
          releaseReserve = r;
        });
      }
      return origReserve(token);
    };
    host.unreserve = async (token: string) => {
      await new Promise<void>((r) => {
        releaseUnreserve = r;
      });
      return origUnreserve(token);
    };

    const restarting = updates.restart();
    await settle();
    // Publish preparation starts while reserve() is in flight.
    page.work = { unsaved: [], running: null, publishing: true };
    updates.setWork(page.work);
    releaseReserve();
    await settle();
    // Publish preparation finishes during unreserve(), handing the publish off to the host.
    page.work = { unsaved: [], running: null, publishing: false };
    host.busy = "a publish is under way";
    updates.setWork(page.work);
    releaseUnreserve();
    await restarting;

    // Must NOT sit stuck in waiting with stale "A publish is being prepared." and no retry.
    expect(state()).toEqual({ kind: "waiting", release: NEW, why: ["A publish is under way."] });
    expect(host.restarts).toBe(0);
    host.busy = null;
    await clock.pass(RETRY_MS);
    expect(host.restarts).toBe(1);
    expect(state().kind).toBe("restarting");
  });

  it("uses live reasons if work changed during unreserve(), and caps immediate retries on flip-flops", async () => {
    const { host, clock, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    let flipFlop = true;
    const origUnreserve = host.unreserve.bind(host);
    page.onFreeze = () => {
      if (flipFlop) page.work = { unsaved: [], running: null, saving: ["sample.review 1.2.0"] };
    };
    host.unreserve = async (token: string) => {
      await origUnreserve(token);
      if (flipFlop) page.work = { unsaved: [], running: null, saving: [] };
    };

    await updates.restart();
    // Bounded immediate retries: falls back to waiting + scheduled retry instead of looping forever.
    expect(host.restarts).toBe(0);
    expect(state().kind).toBe("waiting");
    expect(clock.pending).toBe(1);
    flipFlop = false;
    await clock.pass(RETRY_MS);
    expect(host.restarts).toBe(1);
  });

  it("never in the middle of a publish: the host refuses, and it tries again until it may", async () => {
    const { host, clock, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    host.busy = "a publish is under way";
    await updates.restart();
    expect(state()).toEqual({ kind: "waiting", release: NEW, why: ["A publish is under way."] });
    await clock.pass(RETRY_MS);
    expect(host.restarts).toBe(0);
    // Asking again and again never freezes the page.
    expect(page.log).toEqual([]);
    host.busy = null;
    await clock.pass(RETRY_MS);
    expect(host.restarts).toBe(1);
  });

  it("the owner can choose not to restart after all", async () => {
    const { host, clock, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    host.busy = "a publish is under way";
    await updates.restart();
    updates.cancelRestart();
    expect(state()).toEqual({ kind: "ready", release: NEW });
    host.busy = null;
    await clock.pass(RETRY_MS);
    expect(host.restarts).toBe(0);
    page.work = { unsaved: ["sample.review 1.2.0"], running: null };
    updates.setWork(page.work);
    page.work = { unsaved: [], running: null };
    updates.setWork(page.work);
    await settle();
    expect(host.restarts).toBe(0);
  });

  it("a failed install says so, and can be tried again", async () => {
    const { host, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    host.failNext.restart = new Error("Access is denied. (os error 5)");
    await updates.restart();
    expect(state()).toMatchObject({
      kind: "failed",
      during: "restart",
      says: "Could not install the update. The editor may not write where it is installed. Install the new version by hand.",
    });
    // The host let go of its hold, and the page can be used again.
    expect(host.reserved).toBeNull();
    expect(page.frozen).toBe(0);
    await updates.retry();
    expect(host.restarts).toBe(1);
  });

  /** The host's hold, whose next `n` releases never reach it, and a publish that it holds off. */
  function losing(host: MemoryRelease, n: number) {
    const unreserve = host.unreserve.bind(host);
    const lost = { left: n, asked: 0 };
    host.unreserve = async (token) => {
      lost.asked++;
      if (lost.left-- > 0) throw new Error("the host was not reached");
      return unreserve(token);
    };
    const publish = async () => {
      if (host.reserved) throw new HostError("busy", "the editor is restarting to update");
      return "started";
    };
    return { lost, publish };
  }

  /** A page whose last look, after the hold, finds a new point; the person then goes back or on. */
  function finds(updates: Updates, work: () => Work, goes: () => boolean) {
    let reads = 0;
    updates.page({
      work,
      freeze: () => () => {},
      open: async () =>
        reads++ ? [{ file: "a.json", place: "/title", message: "It is short." }] : [],
      leave: async () => goes(),
    });
  }

  it("a release of the hold that got lost is asked for again on Go back, and a publish starts", async () => {
    const { host, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    const { lost, publish } = losing(host, 1);
    finds(
      updates,
      () => page.work,
      () => false,
    );
    await updates.restart();
    await settle();
    expect(state()).toEqual({ kind: "ready", release: NEW });
    expect([host.reserved, lost.asked]).toEqual([null, 2]);
    expect(await publish()).toBe("started");
    // It is done with: nothing asks for it again.
    updates.setWork({ unsaved: [], running: null, publishing: true });
    await settle();
    expect(lost.asked).toBe(2);
  });

  it("lost on Go back too, it is asked for again with the next publish or run", async () => {
    const { host, clock, updates, page } = setup({ latest: NEW });
    await updates.check();
    const { lost, publish } = losing(host, 2);
    finds(
      updates,
      () => page.work,
      () => false,
    );
    await updates.restart();
    await settle();
    // Nothing goes round by itself.
    await clock.pass(EVERY_MS);
    expect(lost.asked).toBe(2);
    await expect(publish()).rejects.toMatchObject({ kind: "busy" });
    updates.setWork({ unsaved: [], running: null, publishing: true });
    await settle();
    expect(await publish()).toBe("started");
  });

  it("never answered, it is asked for again with other work, and the restart goes on", async () => {
    const { host, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    const unreserve = host.unreserve.bind(host);
    let asked = 0;
    host.unreserve = (token) => (asked++ ? unreserve(token) : new Promise(() => {}));
    finds(
      updates,
      () => page.work,
      () => true,
    );
    const restarting = updates.restart();
    await settle();
    expect([host.reserved === null, state().kind]).toEqual([false, "ready"]);
    updates.setWork({ unsaved: [], running: null, publishing: true });
    await restarting;
    expect([asked, host.restarts]).toEqual([2, 1]);
  });

  it("never answered while nothing else changes, it says so, asks again by itself, and restarts", async () => {
    const { host, clock, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    const unreserve = host.unreserve.bind(host);
    let asked = 0;
    host.unreserve = (token) => (asked++ ? unreserve(token) : new Promise(() => {}));
    finds(
      updates,
      () => page.work,
      () => true,
    );
    const restarting = updates.restart();
    await settle();
    await clock.pass(RELEASE_MS - 1);
    expect([asked, state().kind]).toEqual([1, "ready"]);
    const says: string[][] = [];
    updates.subscribe(() => {
      const s = updates.get().state;
      if (s.kind === "waiting") says.push(s.why);
    });
    await clock.pass(1);
    await restarting;
    expect(says).toEqual([["The last try to restart is still being ended."]]);
    expect([asked, host.restarts]).toEqual([2, 1]);
  });

  it("never answered at all, the person can go back at once, and restart later", async () => {
    const { host, clock, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    const unreserve = host.unreserve.bind(host);
    host.unreserve = () => new Promise(() => {});
    finds(
      updates,
      () => page.work,
      () => true,
    );
    const restarting = updates.restart();
    await settle();
    await clock.pass(3 * RELEASE_MS);
    expect(state().kind).toBe("waiting");
    updates.cancelRestart();
    // Nothing of it is left, although the host never answered.
    await restarting;
    expect(state()).toEqual({ kind: "ready", release: NEW });
    await clock.pass(RELEASE_MS);
    expect([state().kind, host.restarts]).toEqual(["ready", 0]);
    host.unreserve = unreserve;
    await updates.restart();
    expect(host.restarts).toBe(1);
  });

  it("never answered for a restart that was stopped during the last look, it stays stopped", async () => {
    const { host, clock, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    const unreserve = host.unreserve.bind(host);
    let asked = 0;
    host.unreserve = (token) => (asked++ ? unreserve(token) : new Promise(() => {}));
    let reads = 0;
    let read = () => {};
    updates.page({
      work: () => page.work,
      freeze: () => () => {},
      open: () => (reads++ ? new Promise((done) => (read = () => done([]))) : Promise.resolve([])),
    });
    page.work = { unsaved: ["sample.review 1.2.0"], running: null };
    await updates.restart();
    page.work = { unsaved: [], running: null };
    const restarting = updates.restart();
    await settle();
    expect([state().kind, reads]).toEqual(["waiting", 2]);
    updates.cancelRestart();
    read();
    await restarting;
    await clock.pass(3 * RELEASE_MS);
    expect(state()).toEqual({ kind: "ready", release: NEW });
    // Other work comes and goes: nothing restarts by itself, and the hold is let go of.
    updates.setWork({ unsaved: ["sample.review 1.2.0"], running: null });
    updates.setWork({ unsaved: [], running: null });
    await settle();
    expect([state().kind, host.restarts, host.reserved]).toEqual(["ready", 0, null]);
  });

  it("called off with Later before the note says that it waits, it stays off", async () => {
    // Letting go of the last hold, and asking for a new one, each without an answer.
    for (const lost of ["unreserve", "reserve"] as const) {
      const { host, clock, updates, page, state } = setup({ latest: NEW });
      await updates.check();
      const { reserve, unreserve } = host;
      if (lost === "unreserve") {
        page.onFreeze = () => {
          page.work = { unsaved: ["sample.review 1.2.0"], running: null };
        };
        host.unreserve = () => new Promise(() => {});
        void updates.restart();
        await settle();
        await clock.pass(RELEASE_MS);
        updates.cancelRestart();
        await settle();
        page.onFreeze = undefined;
        page.work = { unsaved: [], running: null };
      } else host.reserve = () => new Promise(() => {});
      const restarting = updates.restart();
      await settle();
      expect(state().kind).toBe("ready");
      updates.hide();
      await restarting;
      Object.assign(host, { reserve, unreserve });
      updates.setWork({ unsaved: ["sample.review 1.2.0"], running: null });
      updates.setWork({ unsaved: [], running: null });
      await clock.pass(3 * RELEASE_MS);
      expect([lost, state(), host.restarts, host.reserved]).toEqual([
        lost,
        { kind: "ready", release: NEW },
        0,
        null,
      ]);
    }
  });

  it("never told of its hold, it says so, lets go of it by its name, and restarts", async () => {
    const { host, clock, updates, state } = setup({ latest: NEW });
    await updates.check();
    const reserve = host.reserve.bind(host);
    let asked = 0;
    host.reserve = async (token) => {
      const ready = await reserve(token);
      // The host holds, and nobody hears of it.
      return asked++ ? ready : new Promise(() => {});
    };
    const said: string[] = [];
    updates.subscribe(() => {
      const s = state();
      if (s.kind === "waiting") said.push(...s.why);
    });
    void updates.restart();
    await settle();
    expect(host.reserved).not.toBe(null);
    await clock.pass(RELEASE_MS);
    expect(said).toEqual(["The restart is still being prepared."]);
    expect([asked, host.restarts]).toEqual([2, 1]);
  });

  it("told of its hold only after it was called off, it lets go of it", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    const reserve = host.reserve.bind(host);
    let answer = () => {};
    host.reserve = async (token) => {
      await new Promise<void>((done) => (answer = done));
      return reserve(token);
    };
    const restarting = updates.restart();
    await settle();
    updates.hide();
    await restarting;
    answer();
    await settle();
    expect([state().kind, host.reserved, host.restarts]).toEqual(["ready", null, 0]);
  });

  it("asked to hold only after it was called off, the host doesn't, whether anybody hears of it", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    const reserve = host.reserve.bind(host);
    let arrive = () => {};
    host.reserve = async (token) => {
      await new Promise<void>((done) => (arrive = done));
      await reserve(token).catch(() => {});
      return new Promise(() => {});
    };
    const restarting = updates.restart();
    await settle();
    updates.hide();
    await restarting;
    arrive();
    await settle();
    expect([state().kind, host.reserved]).toEqual(["ready", null]);
    host.reserve = reserve;
    await updates.restart();
    expect(host.restarts).toBe(1);
  });

  it("told that it failed though the host holds, it lets go of it", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    const reserve = host.reserve.bind(host);
    host.reserve = async (token) => {
      await reserve(token);
      throw new Error("the answer got lost");
    };
    await updates.restart();
    await settle();
    expect([state().kind, host.reserved]).toEqual(["failed", null]);
  });

  it("names the version that is ready now, when a newer one came while it was asked for", async () => {
    const { host, clock, updates, state } = setup({ latest: NEW });
    await updates.check();
    const reserve = host.reserve.bind(host);
    host.reserve = () => new Promise(() => {});
    void updates.restart();
    await settle();
    const newer = { ...NEW, version: "9.9.9" };
    host.latest = newer;
    await updates.check();
    await clock.pass(RELEASE_MS);
    expect(state()).toMatchObject({ kind: "waiting", release: newer });
    updates.cancelRestart();
    await settle();
    expect(state()).toEqual({ kind: "ready", release: newer });
    host.reserve = reserve;
    await updates.restart();
    expect(host.restarted).toEqual(["9.9.9"]);
  });

  it("names and installs what the host has ready, when the page knows of another", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    const newer = { ...NEW, version: "9.9.9" };
    host.latest = newer;
    const download = host.download.bind(host);
    host.download = async (progress) => {
      await download(progress);
      throw new Error("the answer got lost");
    };
    await updates.check();
    expect(state()).toEqual({ kind: "ready", release: NEW });
    const told: unknown[] = [];
    updates.subscribe(() => told.push(state()));
    await updates.restart();
    expect(told).toEqual([
      { kind: "ready", release: newer },
      { kind: "restarting", release: newer },
    ]);
    expect(host.restarted).toEqual(["9.9.9"]);
  });

  it("names the version that was downloaded, also when another one was found first", async () => {
    const { host, updates, state } = setup({ latest: NEW });
    const other = { ...NEW, version: "0.1.9" };
    host.failNext.download = new Error("error sending request");
    await updates.check();
    // What the host found is another one by now.
    host.latest = other;
    const told: unknown[] = [];
    updates.subscribe(() => told.push(state()));
    await updates.retry();
    expect(state()).toEqual({ kind: "ready", release: other });
    // Also while it is downloaded, and when that fails.
    expect(told.filter((s) => (s as { release?: unknown }).release === NEW)).toEqual([]);
    expect(told).toContainEqual({ kind: "downloading", release: other, percent: 40 });
  });

  it("forgets no hold that the host was not told to end, however many there are", async () => {
    const { host, updates } = setup({ latest: NEW });
    await updates.check();
    const { reserve, unreserve } = host;
    // The first hold is taken, its answer is lost, and the host can't be told to end it.
    host.reserve = async (token) => {
      await reserve.call(host, token);
      throw new Error("lost");
    };
    host.unreserve = () => Promise.reject(new Error("lost"));
    await updates.restart();
    const first = host.reserved;
    expect(first).not.toBeNull();
    // The next one never reaches the host.
    host.reserve = () => Promise.reject(new Error("lost"));
    await updates.retry();
    await settle();
    expect(host.reserved).toBe(first);
    Object.assign(host, { reserve, unreserve });
    await updates.retry();
    expect([host.restarts, host.reserved]).toEqual([1, null]);
  });

  it("asked for again right after Later, it restarts, though the first still waits", async () => {
    const { host, updates, page } = setup({ latest: NEW });
    await updates.check();
    let answer = () => {};
    let reads = 0;
    updates.page({
      work: () => page.work,
      freeze: () => () => {},
      open: () =>
        reads++ ? Promise.resolve([]) : new Promise((done) => (answer = () => done([]))),
    });
    const first = updates.restart();
    await settle();
    updates.hide();
    await updates.restart();
    answer();
    await first;
    expect([host.restarts, host.reserved]).toEqual([1, null]);
  });

  it("never installs another version than the one it named", async () => {
    const { host, clock, updates, state } = setup({ latest: NEW });
    await updates.check();
    const newer = { ...NEW, version: "9.9.9" };
    host.latest = newer;
    const download = host.download.bind(host);
    let arrive = () => {};
    host.download = async (progress) => {
      await new Promise<void>((done) => (arrive = done));
      return download(progress);
    };
    const looking = updates.check();
    await settle();
    // The newer one is there just before the host gets to the restart.
    const restart = host.restart.bind(host);
    let asked = 0;
    host.restart = async (token, version, nothingUnsaved) => {
      expect(state()).toEqual({ kind: "restarting", release: asked ? newer : NEW });
      if (!asked++) arrive();
      await looking;
      return restart(token, version, nothingUnsaved);
    };
    await updates.restart();
    expect([host.restarted, host.reserved]).toEqual([[], null]);
    expect(state()).toEqual({
      kind: "waiting",
      release: newer,
      why: ["A newer version is ready."],
    });
    await clock.pass(RETRY_MS);
    expect(host.restarted).toEqual(["9.9.9"]);
  });

  it("asked for from the settings, its note is there to call it off", async () => {
    const { host, updates } = setup({ latest: NEW });
    await updates.check();
    updates.hide();
    host.reserve = () => new Promise(() => {});
    void updates.restart();
    expect(noted(updates.get())).toBe(true);
  });

  it("lost before the restart goes on, it is asked for before the next hold, and it restarts", async () => {
    const { host, clock, updates, page, state } = setup({ latest: NEW });
    await updates.check();
    const { lost } = losing(host, 2);
    finds(
      updates,
      () => page.work,
      () => true,
    );
    await updates.restart();
    // The host has the hold still: it waits, and can be stopped, rather than going round.
    expect(state()).toEqual({ kind: "waiting", release: NEW, why: ["A restart is under way."] });
    expect(lost.asked).toBe(2);
    await clock.pass(RETRY_MS);
    expect(host.restarts).toBe(1);
  });

  it("lost when the restart is stopped, or when it never reached the host, it is asked for again", async () => {
    const stopped = setup({ latest: NEW });
    await stopped.updates.check();
    losing(stopped.host, 1);
    // Work that comes while the host is asked: it lets go, and waits.
    stopped.page.onFreeze = () => {
      stopped.page.work = { unsaved: ["sample.review 1.2.0"], running: null };
    };
    await stopped.updates.restart();
    expect(stopped.state().kind).toBe("waiting");
    expect(stopped.host.reserved).not.toBeNull();
    stopped.updates.cancelRestart();
    await settle();
    expect(stopped.host.reserved).toBeNull();

    const { host, updates, state } = setup({ latest: NEW });
    await updates.check();
    host.restart = async () => {
      throw new Error("the host was not reached");
    };
    await updates.restart();
    await settle();
    expect(state()).toMatchObject({ kind: "failed", during: "restart" });
    expect(host.reserved).toBeNull();
  });

  it("the note can be put away, and comes back when something changes", async () => {
    const { updates, page } = setup({ latest: NEW });
    await updates.check();
    updates.hide();
    expect(noted(updates.get())).toBe(false);
    page.work = { unsaved: ["sample.review 1.2.0"], running: null };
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
    expect(
      whyNot({
        unsaved: [],
        running: null,
        typing: ["A box you are typing in", "The rollback's changelog note"],
        standIns: ["a", "b"],
      }),
    ).toEqual([
      "A box you are typing in and the rollback's changelog note have text that is not written yet.",
      "The stand-in results of a and b are not saved.",
    ]);
    expect(whyNot({ unsaved: [], running: null, saving: ["a 1.0.0"], publishing: true })).toEqual([
      "a 1.0.0 is still being saved.",
      "A publish is being prepared.",
    ]);
    expect(whyNot({ unsaved: [], running: null, saving: ["a 1.0.0", "b 2.0.0"] })).toEqual([
      "a 1.0.0 and b 2.0.0 are still being saved.",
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
