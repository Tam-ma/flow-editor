import type { SourceId } from "@flow-editor/core";

/**
 * The app's own copy of the flows repository on GitHub, and the person signed in to it. The host
 * keeps the sign-in (the system's keychain, or `gh` itself) and never gives the page a token: the
 * page sees only the account's name.
 */

/** Who is signed in, and how. */
export interface Account {
  login: string;
  /** Through the GitHub CLI already signed in on this computer, or the app's own sign-in. */
  via: "gh" | "app";
}

/** The copy of the flows on this computer. */
export type CopyState =
  | { state: "none" }
  | { state: "copying"; done: number; total: number }
  | {
      state: "ready";
      /** Changes on GitHub that the copy does not have yet. */
      behind: number;
      /** When GitHub was last asked, as the person's clock shows it. */
      checked: string;
      /** The commit the copy is at. */
      revision: string;
    };

/** Whether GitHub can be reached, and the flows repository read. */
export type Reach = "online" | "offline" | "no-access";

/** A source's rules (schema and catalog) or runner, fetched at the version the flows name. */
export interface Fetched {
  source: SourceId;
  what: "rules" | "runner";
  /** Where it comes from: a repository, or a release of one. */
  from: string;
  /** The version the flows ask for; null when they name none. */
  version: string | null;
  /** The SHA-256 of what is used; null when nothing is. */
  sha256: string | null;
  state: "ok" | "failed" | "unpublished";
  /** Why it failed, or why there is nothing to fetch, in plain words. */
  why?: string;
  /** For a failure: the copy kept from before, and when it was fetched. */
  kept?: { version: string; when: string };
}

export interface GitHubStatus {
  account: Account | null;
  /** The account of a `gh` sign-in on this computer, which the app may use when asked. */
  ghLogin: string | null;
  /** The app was built with a GitHub app to sign in with. */
  appSignIn: boolean;
  /** The repository the flows are in. */
  repository: string;
  copy: CopyState;
  reach: Reach;
  /** The folder the copy is in. */
  place: string;
  fetched: Fetched[];
}

/** The code to enter on GitHub for the app's own sign-in. */
export interface DeviceCode {
  code: string;
  url: string;
}

/** What the page asks of the host about GitHub. Nothing here reads or shows a token. */
export interface GitHubHost {
  status(): Promise<GitHubStatus>;
  /** Called with each new status. Returns the call that stops it. */
  watch(on: (status: GitHubStatus) => void): () => void;
  /** Uses the `gh` sign-in, once the person has said yes. */
  signInWithGh(): Promise<void>;
  /** Starts the app's own sign-in; the host keeps the token in the keychain once approved. */
  startSignIn(): Promise<DeviceCode>;
  signOut(): Promise<void>;
  /** Brings the copy up to date with GitHub. */
  update(): Promise<void>;
  /** Asks GitHub now whether there are new changes. */
  check(): Promise<void>;
}

/** The states the in-memory host can start in, for `pnpm dev` and the pictures. */
export type GitHubSeed =
  | "first-run"
  | "first-run-code"
  | "copying"
  | "up-to-date"
  | "behind"
  | "offline"
  | "no-access"
  | "signed-out"
  | "fetch-failed";

const SHA = (seed: string) => seed.repeat(64 / seed.length).slice(0, 64);

/** Made-up versions of every source's rules and runner. */
function fetchedOf(failed: boolean): Fetched[] {
  return [
    {
      source: "desktop",
      what: "rules",
      from: "sample-org/sample-desktop",
      version: "3c9e1f0",
      sha256: SHA("4b1d"),
      state: "ok",
    },
    {
      source: "desktop",
      what: "runner",
      from: "sample-org/sample-desktop",
      version: null,
      sha256: null,
      state: "unpublished",
      why: "Not published yet",
    },
    failed
      ? {
          source: "lite",
          what: "rules",
          from: "sample-org/sample-lite",
          version: "8a2f6d4",
          sha256: null,
          state: "failed",
          why: "The download did not match its checksum",
          kept: { version: "71c0b3e", when: "18 Dec" },
        }
      : {
          source: "lite",
          what: "rules",
          from: "sample-org/sample-lite",
          version: "8a2f6d4",
          sha256: SHA("9e07"),
          state: "ok",
        },
    {
      source: "lite",
      what: "runner",
      from: "sample-org/sample-lite release flow-runner-8a2f6d4",
      version: "8a2f6d4",
      sha256: SHA("c35a"),
      state: "ok",
    },
    {
      source: "brain",
      what: "rules",
      from: "sample-org/sample-brain",
      version: "e5d4c3b",
      sha256: SHA("07f2"),
      state: "ok",
    },
    {
      source: "brain",
      what: "runner",
      from: "sample-org/sample-brain",
      version: "e5d4c3b",
      sha256: null,
      state: "unpublished",
      why: "Not published yet",
    },
  ];
}

const READY = { state: "ready", behind: 0, checked: "14:05", revision: "5f3a9c2" } as const;

/** A made-up status, as the host would give it in each state. */
export function githubSeed(seed: GitHubSeed): GitHubStatus {
  const base: GitHubStatus = {
    account: { login: "sample-owner", via: "gh" },
    ghLogin: "sample-owner",
    appSignIn: false,
    repository: "sample-org/flows",
    copy: READY,
    reach: "online",
    place: "/Users/owner/Library/Application Support/dev.tamma.flow-editor/flows",
    fetched: fetchedOf(false),
  };
  switch (seed) {
    case "first-run":
      return { ...base, account: null, copy: { state: "none" }, fetched: [] };
    case "first-run-code":
      return { ...base, account: null, appSignIn: true, copy: { state: "none" }, fetched: [] };
    case "copying":
      return { ...base, copy: { state: "copying", done: 1240, total: 3100 }, fetched: [] };
    case "up-to-date":
      return base;
    case "behind":
      return { ...base, copy: { ...READY, behind: 3 } };
    case "offline":
      return { ...base, reach: "offline" };
    case "no-access":
      return { ...base, reach: "no-access", copy: { state: "none" }, fetched: [] };
    case "signed-out":
      return { ...base, account: null };
    case "fetch-failed":
      return { ...base, fetched: fetchedOf(true) };
  }
}

/** A GitHub host in memory: it starts in a made-up state, and moves on as asked. */
export class MemoryGitHub implements GitHubHost {
  private current: GitHubStatus;
  private readonly watchers = new Set<(s: GitHubStatus) => void>();

  constructor(seed: GitHubSeed) {
    this.current = githubSeed(seed);
  }

  private set(next: GitHubStatus) {
    this.current = next;
    for (const w of this.watchers) w(next);
  }

  async status() {
    return this.current;
  }

  watch(on: (s: GitHubStatus) => void) {
    this.watchers.add(on);
    return () => void this.watchers.delete(on);
  }

  async signInWithGh() {
    const login = this.current.ghLogin;
    if (!login) throw new Error("GitHub CLI is not signed in on this computer");
    const copy: CopyState =
      this.current.copy.state === "none"
        ? { state: "copying", done: 0, total: 3100 }
        : this.current.copy;
    this.set({ ...this.current, account: { login, via: "gh" }, copy });
  }

  async startSignIn(): Promise<DeviceCode> {
    if (!this.current.appSignIn) throw new Error("this build has no GitHub app to sign in with");
    return { code: "WDJB-MJHT", url: "https://github.com/login/device" };
  }

  async signOut() {
    this.set({ ...this.current, account: null });
  }

  async update() {
    if (this.current.copy.state === "ready") {
      this.set({ ...this.current, copy: { ...this.current.copy, behind: 0 } });
    }
  }

  async check() {}
}
