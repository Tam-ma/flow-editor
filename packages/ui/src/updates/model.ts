import { failure, HostError } from "../host.ts";
import type { OpenPoint } from "../publish/host.ts";

/** A newer version, as its release says. */
export interface Release {
  version: string;
  /** The release's notes, as written on GitHub. */
  notes: string | null;
}

/** The system the editor runs on, for the words of its warning. */
export type System = "macos" | "windows";

/**
 * What the views need from the machine to update the editor: the Tauri updater in the app, a
 * made-up one in tests, Playwright and `vite dev`.
 */
export interface ReleaseHost {
  /** This build's version. */
  version(): Promise<string>;
  readonly system: System;
  /**
   * Whether this build updates itself: an installed release does; a build of `tauri dev`, or one
   * not in an installed app, does not.
   */
  installed(): Promise<boolean>;
  /** The newest release when it is newer than this build; null when this one is the newest. */
  check(): Promise<Release | null>;
  /**
   * Downloads the release the last check found, checks it against the editor's key, and says which
   * one it was: that is what is ready now. What was downloaded before stays ready until then.
   */
  download(progress: (percent: number | null) => void): Promise<Release>;
  /**
   * The host holds its work for a restart, by a token that the page makes up: refused, as a
   * {@link HostError} of kind `busy`, while a run or a publish is under way (its message says
   * what); from then on none starts. It tells what is ready, which may be another version than
   * the page knows of.
   * With the token {@link restart} and {@link unreserve} are asked, the last also when no answer
   * came to this.
   */
  reserve(token: string): Promise<Release | null>;
  /**
   * Installs what was downloaded and starts the new version, with the token of the hold, the
   * version that the person was told and the page's word, read with the page frozen, that nothing
   * is unsaved. Refused otherwise, as `busy` when a newer version is ready by now; when it fails,
   * the host lets go of its hold.
   */
  restart(token: string, version: string, nothingUnsaved: boolean): Promise<void>;
  /**
   * Lets go of the hold: runs and publishes may start again. From then on the host refuses to hold
   * by this token, also when that was asked before and arrives only now.
   */
  unreserve(token: string): Promise<void>;
  /** Whether this is the first time this install opens: then the system's warning is told. */
  firstRun(): Promise<boolean>;
  /** The note on the system's warning was read: it is not shown again by itself. */
  sawFirstRun(): Promise<void>;
}

/** How often the editor looks for a newer version while it is open, besides when it starts. */
export const EVERY_MS = 4 * 60 * 60 * 1000;
/** How often it tries again to restart while the host has work under way. */
export const RETRY_MS = 5 * 1000;

export type UpdateState =
  /** Not looked for yet. */
  | { kind: "idle" }
  /** This build does not update itself: it is not an installed release. */
  | { kind: "off" }
  | { kind: "checking" }
  /** This version is the newest, as of `at`. */
  | { kind: "current"; at: number }
  | { kind: "downloading"; release: Release; percent: number | null }
  | { kind: "ready"; release: Release }
  /** The owner asked to restart; it waits for each of `why` to end. */
  | { kind: "waiting"; release: Release; why: string[] }
  | { kind: "restarting"; release: Release }
  | {
      kind: "failed";
      during: "check" | "download" | "restart";
      /** The release it was about, when one was found. */
      release: Release | null;
      /** In plain words. */
      says: string;
      /** As the updater said it. */
      details: string;
    };

export interface Snapshot {
  state: UpdateState;
  /** The note over the window was put away until something changes. */
  hidden: boolean;
}

/** Whether the note over the window shows. */
export const noted = ({ state, hidden }: Snapshot): boolean =>
  !hidden && (state.kind === "ready" || state.kind === "waiting" || state.kind === "failed");

/** What the page knows that a restart would lose: unsaved changes and a run that is going. */
export interface Work {
  /** The flows with unsaved changes, as `id version`. */
  unsaved: string[];
  /** The run that is going, as `id`; null when none. */
  running: string | null;
  /** What is typed and not written yet, by what it is (`typing`). */
  typing?: string[];
  /** The flows whose stand-in results are not saved to a file. */
  standIns?: string[];
  /**
   * The flows whose save is still writing, as `id version`. Until it lands, an undo back to the
   * text saved before looks saved, and the write then makes it unsaved.
   */
  saving?: string[];
  /** A publish asked for that the host does not have yet: from the yes until it is started. */
  publishing?: boolean;
}

/** What the page gives the updates: its work as it is now, and a way to freeze it. */
export interface Page {
  /** What a restart would lose, read now. */
  work(): Work;
  /** Stops editing and new operations at once; gives what lets them go on again. */
  freeze(): () => void;
  /** What must still be fixed, which nobody remembers after a restart. */
  open?(): Promise<OpenPoint[]>;
  /**
   * Tells the person of these, or that nobody can say which there are; whether the restart goes on
   * all the same.
   */
  leave?(points: OpenPoint[] | null): Promise<boolean>;
}

/** How long the points may take to be read, before a restart goes on without them. */
export const POINTS_MS = 5_000;

/** How long the host may take to let go of its hold, before it is asked again and the person told. */
export const RELEASE_MS = 5_000;

/** Each point by all it says; one name for all of them when they can't be read. */
const named = (open: OpenPoint[] | null): string[] =>
  open ? open.map((p) => JSON.stringify([p.file, p.place, p.message])) : ["unread"];

const list = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Why the editor may not restart now, one sentence each; none when it may. */
export function whyNot(work: Work): string[] {
  const why: string[] = [];
  const { unsaved } = work;
  if (unsaved.length)
    why.push(`${list(unsaved)} ${unsaved.length === 1 ? "has" : "have"} unsaved changes.`);
  const typed = work.typing ?? [];
  if (typed.length) {
    const what = list(typed.map((t, i) => (i ? t.charAt(0).toLowerCase() + t.slice(1) : t)));
    why.push(`${what} ${typed.length === 1 ? "has" : "have"} text that is not written yet.`);
  }
  if (work.standIns?.length)
    why.push(`The stand-in results of ${list(work.standIns)} are not saved.`);
  const saving = work.saving ?? [];
  if (saving.length)
    why.push(`${list(saving)} ${saving.length === 1 ? "is" : "are"} still being saved.`);
  if (work.publishing) why.push("A publish is being prepared.");
  if (work.running) why.push(`A run of ${work.running} is going.`);
  return why;
}

/** A failure in plain words, with what the updater said behind it. */
export function plain(during: "check" | "download" | "restart", e: unknown) {
  const details = failure(e);
  const lower = details.toLowerCase();
  const what =
    during === "check"
      ? "Could not check for updates."
      : during === "download"
        ? "Could not download the update."
        : "Could not install the update.";
  const why = /signature|verify|minisign|public key/.test(lower)
    ? "It was not signed with the editor's key, so it was not installed."
    : /network|connect|dns|resolve|timed? ?out|offline|unreachable|error sending request/.test(
          lower,
        )
      ? "GitHub could not be reached. Check the connection, then try again."
      : /404|not found|latest\.json/.test(lower)
        ? "The list of releases on GitHub could not be read. Try again later."
        : /permission|access is denied|read-only|eacces|eperm/.test(lower)
          ? "The editor may not write where it is installed. Install the new version by hand."
          : "Try again later, or download it from the releases page.";
  return { says: `${what} ${why}`, details };
}

/** The clock and timers, which the tests replace. */
export interface Clock {
  now(): number;
  later(ms: number, then: () => void): () => void;
}

const REAL: Clock = {
  now: () => Date.now(),
  later: (ms, then) => {
    const t = setTimeout(then, ms);
    return () => clearTimeout(t);
  },
};

/**
 * Looks for a newer version when the editor starts and every {@link EVERY_MS} while it is open,
 * downloads it, and restarts into it when the owner asks: never while there is work a restart
 * would lose. Then it waits, says why, and restarts once that work is done.
 *
 * A restart is one move with the host: the page's work is read as it is; the host holds its own
 * (no run or publish starts from then on); the page is frozen and read once more; and only
 * then is the host told, with its token, that nothing is unsaved.
 */
export class Updates {
  /** The state, and whether its note over the window was put away until something changes. */
  private snap: Snapshot = { state: { kind: "idle" }, hidden: false };
  private readonly listeners = new Set<() => void>();
  private work: Work = { unsaved: [], running: null };
  private pageOf: Page = { work: () => this.work, freeze: () => () => {} };
  /** The release whose download is ready, kept while a newer one is downloaded. */
  private ready: Release | null = null;
  private stopNext: (() => void) | null = null;
  private stopRetry: (() => void) | null = null;
  private started = false;
  private off = false;
  /** A newer release is being downloaded behind the one ready. */
  private behind = false;
  /** The restart that is being asked of the host, by its `restartSeq`; null when none is. */
  private asking: number | null = null;
  /** What the person was told is forgotten, and said yes to: a restart that waits asks once. */
  private agreed = new Set<string>();
  /** Bumped when a waiting restart is cancelled or stopped, so in-flight calls drop cleanly. */
  private restartSeq = 0;
  /**
   * The tokens of the holds that the host has not confirmed to have let go of, each with who waits
   * for an answer about it. More than one, when the host could not be asked several times: any of
   * them may be the one that holds.
   */
  private readonly unreleased = new Map<string, Set<() => void>>();
  /** Who waits for the host's answer to a new hold: told when the restart is stopped. */
  private readonly holding = new Set<() => void>();
  /** Unfreezes the page if the model is stopped while frozen. */
  private unfreezePage: (() => void) | null = null;

  constructor(
    readonly host: ReleaseHost,
    private readonly clock: Clock = REAL,
  ) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly get = (): Snapshot => this.snap;

  private get state(): UpdateState {
    return this.snap.state;
  }

  private set(state: UpdateState) {
    this.snap = { state, hidden: false };
    for (const l of this.listeners) l();
  }

  /** How the page's work is read, and how the page is frozen for a restart. */
  page(page: Page): void {
    this.pageOf = page;
  }

  /** Looks now, and every {@link EVERY_MS} from now on. Once; never in a build not installed. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.host.installed().then(
      (installed) => {
        if (installed) return this.check();
        this.off = true;
        this.set({ kind: "off" });
      },
      () => {
        this.off = true;
        this.set({ kind: "off" });
      },
    );
  }

  /** Stops looking, and stops waiting to restart. */
  stop(): void {
    this.stopWaiting();
    this.stopNext?.();
    this.stopRetry?.();
    this.stopNext = this.stopRetry = null;
    this.unfreezePage?.();
    this.unfreezePage = null;
    this.started = false;
  }

  private schedule() {
    this.stopNext?.();
    this.stopNext = this.started ? this.clock.later(EVERY_MS, () => void this.check()) : null;
  }

  /**
   * Looks for a newer version, and downloads it. With one ready already, a newer one is
   * downloaded behind it, and takes its place only once it is downloaded and checked.
   */
  async check(): Promise<void> {
    const { kind } = this.state;
    if (this.off || ["checking", "downloading", "restarting"].includes(kind) || this.behind) return;
    if (this.ready) return this.lookBehind(this.ready);
    this.set({ kind: "checking" });
    let release: Release | null;
    try {
      release = await this.host.check();
    } catch (e) {
      this.set({ kind: "failed", during: "check", release: null, ...plain("check", e) });
      this.schedule();
      return;
    }
    if (!release) {
      this.set({ kind: "current", at: this.clock.now() });
      this.schedule();
      return;
    }
    await this.download(release);
  }

  /** Looks for one newer than the one ready, without a word unless one is ready in its place. */
  private async lookBehind(ready: Release) {
    this.behind = true;
    try {
      const release = await this.host.check();
      if (release && release.version !== ready.version) {
        this.took(await this.host.download(() => {}));
      }
    } catch {
      // The one ready stays ready; the next look may do better.
    } finally {
      this.behind = false;
      this.schedule();
    }
  }

  /** A newer release is ready in the place of the one before. */
  private took(release: Release) {
    this.ready = release;
    const { state } = this;
    if (state.kind === "ready") this.set({ kind: "ready", release });
    else if (state.kind === "waiting") this.set({ ...state, release });
    else if (state.kind === "failed" && state.release) this.set({ ...state, release });
  }

  private async download(release: Release) {
    this.stopNext?.();
    this.stopNext = null;
    this.set({ kind: "downloading", release, percent: null });
    let got: Release;
    try {
      got = await this.host.download((percent) => {
        if (this.state.kind === "downloading" && this.state.percent !== percent)
          this.set({ kind: "downloading", release, percent });
      });
    } catch (e) {
      this.set({ kind: "failed", during: "download", release, ...plain("download", e) });
      this.schedule();
      return;
    }
    this.ready = got;
    this.set({ kind: "ready", release: got });
    this.schedule();
  }

  /** What a restart would lose, as the page has it now. A restart waiting for it goes on. */
  setWork(work: Work): void {
    // Every reason, as it is said: a change to any of them is a change.
    const key = (w: Work) => whyNot(w).join("\n");
    const same = key(work) === key(this.work);
    this.work = work;
    if (same) return;
    // It may be a run or a publish that starts, which the host would refuse.
    void this.release();
    if (this.state.kind === "waiting") void this.restart();
  }

  /** The one that a restart would install: a newer one may be ready since `known` was read. */
  private newest(known: Release): Release {
    return this.ready ?? known;
  }

  private wait(known: Release, why: string[]) {
    const { state } = this;
    const release = this.newest(known);
    if (
      state.kind !== "waiting" ||
      why.join() !== state.why.join() ||
      release.version !== state.release.version
    )
      this.set({ kind: "waiting", release, why });
  }

  /**
   * Has the host let go of `token`, and of every hold before it that it has not confirmed. A token
   * is kept until the host says that it let go: without it no run or publish would start again. So
   * it is asked again before the next hold, when the person goes back, and with other work; what is
   * let go of twice is no other hold. It waits until there is an answer about each of them, also to
   * an earlier question, for one may be lost.
   */
  private async release(token?: string): Promise<void> {
    if (token !== undefined && !this.unreleased.has(token)) this.unreleased.set(token, new Set());
    await Promise.all([...this.unreleased.keys()].map((owed) => this.letGoOf(owed)));
  }

  private letGoOf(token: string): Promise<void> {
    const waiting = this.unreleased.get(token) ?? new Set();
    const answered = new Promise<void>((done) => waiting.add(done));
    const done = () => {
      for (const goOn of waiting) goOn();
      waiting.clear();
    };
    this.host.unreserve(token).then(() => {
      this.unreleased.delete(token);
      done();
    }, done);
    return answered;
  }

  /**
   * Waits until the host answered to that. An answer may be lost, and nothing else may ever change:
   * so after a while the person is told, who may go back, and the host is asked again. A restart
   * that was stopped, which `seq` says, only has its hold let go of: it waits and says nothing.
   */
  private async letGo(seq: number, release: Release, token?: string): Promise<void> {
    if (seq !== this.restartSeq) void this.release(token);
    while (seq === this.restartSeq) {
      let stop = () => {};
      const late = new Promise<boolean>((done) => {
        stop = this.clock.later(RELEASE_MS, () => done(true));
      });
      const isLate = await Promise.race([this.release(token).then(() => false), late]);
      stop();
      if (!isLate || seq !== this.restartSeq) return;
      this.wait(release, ["The last try to restart is still being ended."]);
    }
  }

  /** Nobody waits for the host's answer any more: the restart was stopped. */
  private stopWaiting() {
    this.restartSeq++;
    for (const waiting of [...this.unreleased.values(), this.holding]) {
      for (const goOn of waiting) goOn();
      waiting.clear();
    }
  }

  /**
   * Asks the host for a hold by the name of `token`, and what is ready there. Null when no answer comes in time or the
   * restart is stopped: the host may have it all the same, or only get to it later. So whoever
   * asked lets go of it, and what was let go of holds nothing any more.
   */
  private async hold(token: string): Promise<{ ready: Release | null } | null> {
    let stop = () => {};
    let goOn = () => {};
    const none = new Promise<null>((done) => {
      goOn = () => done(null);
      stop = this.clock.later(RELEASE_MS, goOn);
    });
    this.holding.add(goOn);
    try {
      return await Promise.race([this.host.reserve(token).then((ready) => ({ ready })), none]);
    } finally {
      stop();
      this.holding.delete(goOn);
    }
  }

  /** The host is busy: it says so, and asks again in a while. */
  private busy(release: Release, e: HostError) {
    this.wait(release, [sentence(e.message)]);
    this.stopRetry?.();
    this.stopRetry = this.clock.later(RETRY_MS, () => void this.restart());
  }

  /** Restarts into the version downloaded, or waits for the work under way to end. */
  async restart(): Promise<void> {
    const seq = this.restartSeq;
    // One that was called off may still wait for an answer: it does nothing more.
    if (this.asking === seq) return;
    this.asking = seq;
    // The note is where it can be called off.
    if (this.snap.hidden) this.set(this.state);
    try {
      await this.restarting();
    } finally {
      if (this.asking === seq) this.asking = null;
    }
  }

  /** What must still be fixed; null when that can't be read, or no answer comes in time. */
  private open(): Promise<OpenPoint[] | null> {
    return new Promise((done) => {
      const stop = this.clock.later(POINTS_MS, () => done(null));
      const look = async () => (await this.pageOf.open?.()) ?? [];
      look()
        .then(done, () => done(null))
        .finally(stop);
    });
  }

  /** Whether the person was not told yet of any of these. */
  private isNew(open: OpenPoint[] | null): boolean {
    return named(open).some((point) => !this.agreed.has(point));
  }

  private async restarting(): Promise<void> {
    const seq = this.restartSeq;
    let attempts = 0;
    /** What the last reading said that the person was not told of yet. */
    let late: { open: OpenPoint[] | null } | null = null;
    if (this.state.kind === "ready") this.agreed.clear();
    while (true) {
      const { state } = this;
      if (state.kind !== "ready" && state.kind !== "waiting") return;
      const release = this.ready ?? state.release;
      this.stopRetry?.();
      this.stopRetry = null;
      // The page as it is now: what it says needs no word with the host.
      const why = whyNot(this.pageOf.work());
      if (why.length) return this.wait(release, why);
      // Read once more, that could be gone, and come again with the next hold: for ever.
      const open = late ? late.open : await this.open();
      late = null;
      if (seq !== this.restartSeq) return;
      if (this.isNew(open)) {
        const goes = (await this.pageOf.leave?.(open)) ?? true;
        if (seq !== this.restartSeq) return;
        if (!goes) {
          void this.release();
          return this.set({ kind: "ready", release: this.newest(release) });
        }
        for (const point of named(open)) this.agreed.add(point);
      }
      await this.letGo(seq, release);
      if (seq !== this.restartSeq) return;
      const token = crypto.randomUUID();
      let held: { ready: Release | null } | null;
      try {
        held = await this.hold(token);
      } catch (e) {
        const isBusy = e instanceof HostError && e.kind === "busy";
        // Any other failure may be of the answer alone, and the host holds all the same.
        if (!isBusy) void this.release(token);
        if (seq !== this.restartSeq) return;
        if (isBusy) return this.busy(release, e);
        this.set({
          kind: "failed",
          during: "restart",
          release: this.newest(release),
          ...plain("restart", e),
        });
        return;
      }
      if (seq !== this.restartSeq) {
        void this.release(token);
        return;
      }
      if (!held) {
        this.wait(release, ["The restart is still being prepared."]);
        await this.letGo(seq, release, token);
        if (seq !== this.restartSeq) return;
        continue;
      }
      // What the host would install is what the person is told.
      if (held.ready && held.ready.version !== this.newest(release).version) this.took(held.ready);
      // No publish goes on any more, so nothing more is found. What was, up to here, is said first.
      const last = await this.open();
      if (this.isNew(last)) late = { open: last };
      if (late || seq !== this.restartSeq) {
        await this.letGo(seq, release, token);
        if (seq !== this.restartSeq) return;
        continue;
      }
      // No run or publish starts now. Nothing more is typed or done in the page either, and what
      // it has is read once more: a box left as it froze may have written into a flow.
      const unfreeze = this.pageOf.freeze();
      this.unfreezePage = unfreeze;
      const releasePage = () => {
        if (this.unfreezePage === unfreeze) this.unfreezePage = null;
        unfreeze();
      };
      const still = whyNot(this.pageOf.work());
      if (still.length) {
        releasePage();
        await this.letGo(seq, release, token);
        if (seq !== this.restartSeq) return;
        const now = whyNot(this.pageOf.work());
        if (now.length) return this.wait(release, now);
        // The work that held us finished while we let go of the host's hold: retry immediately
        // (up to a small cap so a flip-flopping page cannot spin forever).
        attempts++;
        if (attempts < 4) continue;
        this.wait(release, still);
        this.stopRetry = this.clock.later(RETRY_MS, () => void this.restart());
        return;
      }
      const latestRelease = this.newest(release);
      this.set({ kind: "restarting", release: latestRelease });
      this.stopNext?.();
      this.stopNext = null;
      try {
        await this.host.restart(token, latestRelease.version, true);
      } catch (e) {
        releasePage();
        // It may never have reached the host, which lets go by itself otherwise.
        void this.release(token);
        this.schedule();
        if (e instanceof HostError && e.kind === "busy") return this.busy(latestRelease, e);
        this.set({
          kind: "failed",
          during: "restart",
          release: this.newest(latestRelease),
          ...plain("restart", e),
        });
      }
      return;
    }
  }

  /** The owner chose not to restart now: the update stays ready. */
  cancelRestart(): void {
    if (this.state.kind !== "waiting") return;
    this.stopWaiting();
    this.stopRetry?.();
    this.stopRetry = null;
    void this.release();
    this.set({ kind: "ready", release: this.newest(this.state.release) });
  }

  /**
   * Puts the note away; it comes back when something changes. Looking goes on, but a restart that
   * was asked for and still waits for the host doesn't.
   */
  hide(): void {
    if (this.asking === this.restartSeq && this.state.kind === "ready") {
      this.stopWaiting();
      void this.release();
    }
    this.snap = { ...this.snap, hidden: true };
    for (const l of this.listeners) l();
  }

  /**
   * Tries again what failed. A download begins with a look: what the host downloads is what it found
   * last, and that is what the person is told.
   */
  async retry(): Promise<void> {
    const { state } = this;
    if (state.kind !== "failed") return;
    if (state.during === "restart" && state.release) {
      this.set({ kind: "ready", release: state.release });
      return this.restart();
    }
    this.set({ kind: "idle" });
    return this.check();
  }
}

const sentence = (s: string) => {
  const t = s.trim();
  const first = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(first) ? first : `${first}.`;
};
