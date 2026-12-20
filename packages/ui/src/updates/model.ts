import { failure, HostError } from "../host.ts";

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
  /** The newest release when it is newer than this build; null when this one is the newest. */
  check(): Promise<Release | null>;
  /** Downloads the release the last check found, and checks it against the editor's key. */
  download(progress: (percent: number | null) => void): Promise<void>;
  /**
   * Installs what was downloaded and starts the new version. Refused, as a {@link HostError} of
   * kind `busy`, while the host has work under way; its message says what.
   */
  restart(): Promise<void>;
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
}

const list = (names: string[]) =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/** Why the editor may not restart now, one sentence each; none when it may. */
export function whyNot(work: Work): string[] {
  const why: string[] = [];
  const { unsaved } = work;
  if (unsaved.length)
    why.push(`${list(unsaved)} ${unsaved.length === 1 ? "has" : "have"} unsaved changes.`);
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
 */
export class Updates {
  /** The state, and whether its note over the window was put away until something changes. */
  private snap: Snapshot = { state: { kind: "idle" }, hidden: false };
  private readonly listeners = new Set<() => void>();
  private work: Work = { unsaved: [], running: null };
  private stopNext: (() => void) | null = null;
  private stopRetry: (() => void) | null = null;
  private started = false;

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

  /** Looks now, and every {@link EVERY_MS} from now on. Once. */
  start(): void {
    if (this.started) return;
    this.started = true;
    void this.check();
  }

  /** Stops looking, and stops waiting to restart. */
  stop(): void {
    this.stopNext?.();
    this.stopRetry?.();
    this.stopNext = this.stopRetry = null;
    this.started = false;
  }

  private schedule() {
    this.stopNext?.();
    this.stopNext = this.started ? this.clock.later(EVERY_MS, () => void this.check()) : null;
  }

  /** Looks for a newer version, and downloads it. Nothing while one is found already. */
  async check(): Promise<void> {
    const { kind } = this.state;
    if (["checking", "downloading", "ready", "waiting", "restarting"].includes(kind)) return;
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

  private async download(release: Release) {
    this.stopNext?.();
    this.stopNext = null;
    this.set({ kind: "downloading", release, percent: null });
    try {
      await this.host.download((percent) => {
        if (this.state.kind === "downloading" && this.state.percent !== percent)
          this.set({ kind: "downloading", release, percent });
      });
    } catch (e) {
      this.set({ kind: "failed", during: "download", release, ...plain("download", e) });
      this.schedule();
      return;
    }
    this.set({ kind: "ready", release });
  }

  /** What a restart would lose, as the page has it now. A restart waiting for it goes on. */
  setWork(work: Work): void {
    const same =
      work.running === this.work.running &&
      work.unsaved.join("\n") === this.work.unsaved.join("\n");
    this.work = work;
    if (same) return;
    if (this.state.kind === "waiting") void this.restart();
  }

  /** Restarts into the version downloaded, or waits for the work under way to end. */
  async restart(): Promise<void> {
    const { state } = this;
    if (state.kind !== "ready" && state.kind !== "waiting") return;
    const { release } = state;
    const why = whyNot(this.work);
    if (why.length) {
      this.stopRetry?.();
      this.stopRetry = null;
      if (state.kind !== "waiting" || why.join() !== state.why.join())
        this.set({ kind: "waiting", release, why });
      return;
    }
    this.set({ kind: "restarting", release });
    try {
      await this.host.restart();
    } catch (e) {
      if (e instanceof HostError && e.kind === "busy") {
        // The host has work the page does not know of, such as a publish: it tries again.
        this.set({ kind: "waiting", release, why: [`${sentence(e.message)}`] });
        this.stopRetry?.();
        this.stopRetry = this.clock.later(RETRY_MS, () => void this.restart());
        return;
      }
      this.set({ kind: "failed", during: "restart", release, ...plain("restart", e) });
    }
  }

  /** The owner chose not to restart now: the update stays ready. */
  cancelRestart(): void {
    if (this.state.kind !== "waiting") return;
    this.stopRetry?.();
    this.stopRetry = null;
    this.set({ kind: "ready", release: this.state.release });
  }

  /** Puts the note away; it comes back when something changes. */
  hide(): void {
    this.snap = { ...this.snap, hidden: true };
    for (const l of this.listeners) l();
  }

  /** Tries again what failed. */
  async retry(): Promise<void> {
    const { state } = this;
    if (state.kind !== "failed") return;
    if (state.during === "download" && state.release) return this.download(state.release);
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
