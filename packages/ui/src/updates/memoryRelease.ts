import { HostError } from "../host.ts";
import type { Release, ReleaseHost, System } from "./model.ts";

type Op = "check" | "download" | "restart" | "saw";

export interface MemoryReleaseSeed {
  version?: string;
  system?: System;
  /** Whether this build updates itself: an installed release. Yes unless said. */
  installed?: boolean;
  /** The first time this install opens. */
  firstRun?: boolean;
  /** What the next check finds. */
  latest?: Release | null;
  /** The next call of each kind fails, saying this. */
  fails?: Partial<Record<Op, string>>;
}

/**
 * A made-up updater, for tests, Playwright and `vite dev`: nothing is downloaded or installed.
 * A test sets what the next check finds ({@link latest}), makes the next call of one kind fail
 * ({@link failNext}), says the host is busy ({@link busy}), and sees the restarts asked for. It
 * holds a restart as the app's host does: with a token, refused while busy, let go on failure.
 */
export class MemoryRelease implements ReleaseHost {
  system: System;
  private own: string;
  private first: boolean;
  private isInstalled: boolean;
  latest: Release | null;
  readonly failNext: Partial<Record<Op, Error>> = {};
  /** Work of the host's own a restart would lose, such as a publish: its message. */
  busy: string | null = null;
  /** How many times the editor was restarted into a new version. */
  restarts = 0;
  /** The versions it was restarted into, in order. */
  readonly restarted: string[] = [];
  /** How many times it looked for a newer version. */
  checks = 0;
  /** How many times the note on the warning was marked as seen. */
  saws = 0;
  /** The token of the hold for a restart, while there is one. */
  reserved: string | null = null;
  private found: Release | null = null;
  /** What was downloaded, and stays ready until a newer one is. */
  private downloaded: Release | null = null;
  /** The tokens that were let go of: none of them holds any more. */
  private readonly over = new Set<string>();

  constructor(seed: MemoryReleaseSeed = {}) {
    this.own = seed.version ?? "0.1.0";
    this.system = seed.system ?? "macos";
    this.first = seed.firstRun ?? false;
    this.isInstalled = seed.installed ?? true;
    this.latest = seed.latest ?? null;
    this.reseed({ fails: seed.fails ?? {} });
  }

  /** As if it had been made with `seed`: what a page is opened with, before the window asks. */
  reseed(seed: MemoryReleaseSeed): void {
    if (seed.version !== undefined) this.own = seed.version;
    if (seed.system !== undefined) this.system = seed.system;
    if (seed.installed !== undefined) this.isInstalled = seed.installed;
    if (seed.firstRun !== undefined) this.first = seed.firstRun;
    if (seed.latest !== undefined) this.latest = seed.latest;
    for (const [op, message] of Object.entries(seed.fails ?? {}))
      this.failNext[op as Op] = new Error(message);
  }

  private fail(op: Op) {
    const e = this.failNext[op];
    delete this.failNext[op];
    if (e) throw e;
  }

  async version() {
    return this.own;
  }

  async installed() {
    return this.isInstalled;
  }

  async check() {
    this.checks++;
    this.fail("check");
    this.found = this.latest;
    return this.found;
  }

  async download(progress: (percent: number | null) => void) {
    const found = this.found;
    if (!found) throw new Error("no update was found");
    for (const p of [0, 40, 100]) progress(p);
    this.fail("download");
    this.downloaded = found;
    return found;
  }

  async reserve(token: string) {
    if (this.over.has(token)) throw new HostError("invalid", "this restart was stopped");
    if (!this.downloaded) throw new HostError("missing", "the update is not downloaded");
    if (this.reserved) throw new HostError("busy", "a restart is under way");
    if (this.busy) throw new HostError("busy", this.busy);
    this.reserved = token;
    return this.downloaded;
  }

  async restart(token: string, version: string, nothingUnsaved: boolean) {
    if (!this.reserved || token !== this.reserved)
      throw new HostError("invalid", "no restart was asked for");
    this.reserved = null;
    if (!nothingUnsaved) throw new HostError("busy", "there are unsaved changes");
    const downloaded = this.downloaded;
    if (!downloaded) throw new Error("no update was downloaded");
    if (downloaded.version !== version) throw new HostError("busy", "a newer version is ready");
    this.fail("restart");
    this.restarts++;
    this.restarted.push(downloaded.version);
  }

  async unreserve(token: string) {
    this.over.add(token);
    if (token === this.reserved) this.reserved = null;
  }

  async firstRun() {
    return this.first;
  }

  async sawFirstRun() {
    this.fail("saw");
    this.saws++;
    this.first = false;
  }
}
