import { HostError } from "../host.ts";
import type { Release, ReleaseHost, System } from "./model.ts";

export interface MemoryReleaseSeed {
  version?: string;
  system?: System;
  /** The first time this install opens. */
  firstRun?: boolean;
  /** What the next check finds. */
  latest?: Release | null;
  /** The next call of each kind fails, saying this. */
  fails?: Partial<Record<"check" | "download" | "restart", string>>;
}

/**
 * A made-up updater, for tests, Playwright and `vite dev`: nothing is downloaded or installed.
 * A test sets what the next check finds ({@link latest}), makes the next call of one kind fail
 * ({@link failNext}), says the host is busy ({@link busy}), and sees the restarts asked for.
 */
export class MemoryRelease implements ReleaseHost {
  system: System;
  private own: string;
  private first: boolean;
  latest: Release | null;
  readonly failNext: Partial<Record<"check" | "download" | "restart", Error>> = {};
  /** Work of the host's own a restart would lose, such as a publish: its message. */
  busy: string | null = null;
  /** How many times the editor was restarted into a new version. */
  restarts = 0;
  private found: Release | null = null;
  private downloaded = false;

  constructor(seed: MemoryReleaseSeed = {}) {
    this.own = seed.version ?? "0.1.0";
    this.system = seed.system ?? "macos";
    this.first = seed.firstRun ?? false;
    this.latest = seed.latest ?? null;
    this.reseed({ fails: seed.fails ?? {} });
  }

  /** As if it had been made with `seed`: what a page is opened with, before the window asks. */
  reseed(seed: MemoryReleaseSeed): void {
    if (seed.version !== undefined) this.own = seed.version;
    if (seed.system !== undefined) this.system = seed.system;
    if (seed.firstRun !== undefined) this.first = seed.firstRun;
    if (seed.latest !== undefined) this.latest = seed.latest;
    for (const [op, message] of Object.entries(seed.fails ?? {}))
      this.failNext[op as "check"] = new Error(message);
  }

  private fail(op: "check" | "download" | "restart") {
    const e = this.failNext[op];
    delete this.failNext[op];
    if (e) throw e;
  }

  async version() {
    return this.own;
  }

  async check() {
    this.fail("check");
    this.found = this.latest;
    this.downloaded = false;
    return this.found;
  }

  async download(progress: (percent: number | null) => void) {
    if (!this.found) throw new Error("no update was found");
    for (const p of [0, 40, 100]) progress(p);
    this.fail("download");
    this.downloaded = true;
  }

  async restart() {
    if (!this.downloaded) throw new Error("no update was downloaded");
    if (this.busy) throw new HostError("busy", this.busy);
    this.fail("restart");
    this.restarts++;
  }

  async firstRun() {
    return this.first;
  }

  async sawFirstRun() {
    this.first = false;
  }
}
