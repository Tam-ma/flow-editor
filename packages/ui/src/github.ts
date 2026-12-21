import type { SourceId } from "@flow-editor/core";

/**
 * The app's own copy of the flows repository on GitHub, and the person signed in to it. The host
 * keeps the sign-in (the system's keychain, or `gh` itself) and never gives the page a token: the
 * page sees only the account's name and the copy's state.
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
  | {
      state: "copying";
      /** Optional file counts when known; omitted when git does not report reliable progress. */
      done?: number;
      total?: number;
    }
  | {
      state: "ready";
      /** Changes on GitHub that the copy does not have yet. */
      behind: number;
      /** The commit the copy is at. */
      revision: string;
      /** When GitHub was last asked, as the person's clock shows it. */
      checked?: string;
    };

/** Whether GitHub can be reached, and the flows repository read. */
export type Reach = "online" | "offline" | "no-access";

/** The app's own device-code sign-in under way, or how the last one ended. */
export type SignInState =
  | { attempt: number; state: "waiting" }
  | { attempt: number; state: "done" }
  | { attempt: number; state: "failed"; why: string };

/** What the host returns when the app's own device-code sign-in starts. */
export interface SignInStarted {
  attempt: number;
  code: string;
  url: string;
}

/** A source's rules (schema and catalog) or runner, at the version the flows name. */
export type Fetched = {
  source: SourceId;
  what: "rules" | "runner";
  /** Where it comes from: a repository, or null when the flows name none. */
  from: string | null;
  /** The commit the flows ask for; null when they name none. */
  version: string | null;
  /** For a failure: the copy kept from before, when known. */
  kept?: { version: string; when?: string };
} & (
  | { state: "kept"; sha256: string }
  | { state: "available"; asset: number; size: number }
  | { state: "unpublished"; why: string }
  | { state: "failed"; why: string; detail?: string | null }
  | { state: "unknown" }
);

/** The runner release asset shown to the person, sent back when asking to download it. */
export interface RunnerShown {
  repository: string;
  commit: string;
  asset: number;
  size: number;
}

export interface GitHubStatus {
  account: Account | null;
  /** The account of a `gh` sign-in on this computer: offered, never used unasked. */
  ghLogin: string | null;
  /** The app was built with a public OAuth client id for device-code sign-in. */
  appSignIn: boolean;
  /** The repository the flows are in. */
  repository: string;
  copy: CopyState;
  reach: Reach;
  /** The folder the copy is in. */
  place: string;
  /** Why the last call to GitHub failed, in plain words; null when none. */
  problem: string | null;
  /** The app's own sign-in under way, or how the last one ended. */
  signIn: SignInState | null;
  /** When GitHub was last checked in this session, if known. */
  checked?: string;
  /** Each source's rules and runner, as kept on this computer. */
  fetched: Fetched[];
}

/** What the page asks of the host about GitHub. Nothing here reads, stores, or shows a token. */
export interface GitHubHost {
  /** Whether to check for changes automatically on startup when signed in with a ready copy. */
  readonly autoCheck?: boolean;
  /** Polling interval in ms while waiting for device-code approval or copying (defaults to 1500). */
  readonly pollMs?: number;
  /** Current status and cached tooling without contacting GitHub (`refresh: true` re-probes `gh`). */
  status(opts?: { refresh?: boolean }): Promise<GitHubStatus>;
  /** Optional push subscription for status changes; returns an unsubscribe call. */
  watch?(on: (status: GitHubStatus) => void): () => void;
  /** Uses the `gh` sign-in of `login`, only after the person agreed to that account. */
  signInWithGh(login: string): Promise<void>;
  /** Starts the app's own device-code sign-in; the host keeps the token in the keychain once approved. */
  startSignIn(): Promise<SignInStarted>;
  /** Cancels any device-code sign-in under way so it never persists credentials or account state. */
  cancelSignIn?(): Promise<void>;
  /** Opens a validated GitHub device verification URL in the system browser. */
  openVerification?(url: string): Promise<void>;
  /** Signs out, removing the app's token from the keychain and forgetting the account. */
  signOut(): Promise<void>;
  /** Makes the copy on first run, or fetches new changes from GitHub. */
  check(): Promise<void>;
  /** Brings the copy up to date with the changes last fetched. */
  update(): Promise<void>;
  /** Each source's rules and runner as kept on this computer, without asking GitHub. */
  tools(): Promise<Fetched[]>;
  /** Fetches each source's rules at the version the flows name, and checks runner releases. */
  checkTools(): Promise<Fetched[]>;
  /** Downloads a source's runner as shown to the person. */
  getRunner?(source: SourceId, shown: RunnerShown): Promise<Fetched[]>;
}

/** Formats a clock time as HH:MM in local time for "Last checked". */
export function formatCheckedTime(date = new Date()): string {
  const h = String(date.getHours()).padStart(2, "0");
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

/** The states the in-memory host can start in, for `pnpm dev`, tests, and the pictures. */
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
      state: "kept",
      sha256: SHA("4b1d"),
    },
    {
      source: "desktop",
      what: "runner",
      from: "sample-org/sample-desktop",
      version: null,
      state: "unpublished",
      why: "Not published yet",
    },
    failed
      ? {
          source: "lite",
          what: "rules",
          from: "sample-org/sample-lite",
          version: "8a2f6d4",
          state: "failed",
          why: "The download was not the file expected",
          detail: null,
          kept: { version: "71c0b3e", when: "18 Dec" },
        }
      : {
          source: "lite",
          what: "rules",
          from: "sample-org/sample-lite",
          version: "8a2f6d4",
          state: "kept",
          sha256: SHA("9e07"),
        },
    {
      source: "lite",
      what: "runner",
      from: "sample-org/sample-lite",
      version: "8a2f6d4",
      state: "kept",
      sha256: SHA("c35a"),
    },
    {
      source: "brain",
      what: "rules",
      from: "sample-org/sample-brain",
      version: "e5d4c3b",
      state: "kept",
      sha256: SHA("07f2"),
    },
    {
      source: "brain",
      what: "runner",
      from: "sample-org/sample-brain",
      version: "e5d4c3b",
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
    problem: null,
    signIn: null,
    checked: "14:05",
    fetched: fetchedOf(false),
  };
  switch (seed) {
    case "first-run":
      return {
        ...base,
        account: null,
        copy: { state: "none" },
        checked: undefined,
        fetched: [],
      };
    case "first-run-code":
      return {
        ...base,
        account: null,
        appSignIn: true,
        copy: { state: "none" },
        checked: undefined,
        fetched: [],
      };
    case "copying":
      return {
        ...base,
        copy: { state: "copying" },
        checked: undefined,
        fetched: [],
      };
    case "up-to-date":
      return base;
    case "behind":
      return { ...base, copy: { ...READY, behind: 3 } };
    case "offline":
      return { ...base, reach: "offline", problem: "GitHub cannot be reached" };
    case "no-access":
      return {
        ...base,
        reach: "no-access",
        copy: { state: "none" },
        problem: "this account cannot open sample-org/flows",
        checked: undefined,
        fetched: [],
      };
    case "signed-out":
      return { ...base, account: null };
    case "fetch-failed":
      return { ...base, fetched: fetchedOf(true) };
  }
}

/** A GitHub host in memory: it starts in a made-up state, and moves on as asked. */
export class MemoryGitHub implements GitHubHost {
  private current: GitHubStatus;
  private attempt = 0;
  private readonly watchers = new Set<(s: GitHubStatus) => void>();

  constructor(seed: GitHubSeed | GitHubStatus) {
    this.current = typeof seed === "string" ? githubSeed(seed) : structuredClone(seed);
  }

  /** Replaces the current status and notifies watchers, for tests. */
  setStatus(next: GitHubStatus) {
    this.current = next;
    for (const w of this.watchers) w(next);
  }

  async status(_opts?: { refresh?: boolean }) {
    return this.current;
  }

  watch(on: (s: GitHubStatus) => void) {
    this.watchers.add(on);
    return () => void this.watchers.delete(on);
  }

  async signInWithGh(login: string) {
    const offered = this.current.ghLogin;
    if (!offered) throw new Error("GitHub command-line tool is not signed in on this computer");
    if (login !== offered) {
      throw new Error(
        `the GitHub command-line tool is signed in as ${offered} now, not ${login}: say again whether to use it`,
      );
    }
    const copy: CopyState =
      this.current.copy.state === "none" ? { state: "copying" } : this.current.copy;
    this.setStatus({
      ...this.current,
      account: { login: offered, via: "gh" },
      copy,
      reach: "online",
      problem: null,
      signIn: null,
    });
  }

  async startSignIn(): Promise<SignInStarted> {
    if (!this.current.appSignIn) {
      throw new Error("this build has no GitHub app to sign in with");
    }
    const attempt = ++this.attempt;
    this.setStatus({
      ...this.current,
      signIn: { attempt, state: "waiting" },
    });
    return { attempt, code: "WDJB-MJHT", url: "https://github.com/login/device" };
  }

  async cancelSignIn() {
    this.attempt++;
    if (this.current.signIn) {
      this.setStatus({ ...this.current, signIn: null });
    }
  }

  async signOut() {
    this.attempt++;
    this.setStatus({
      ...this.current,
      account: null,
      signIn: null,
      problem: null,
    });
  }

  async check() {
    if (!this.current.account) throw new Error("sign in to GitHub first");
  }

  async update() {
    if (this.current.copy.state === "ready") {
      this.setStatus({
        ...this.current,
        copy: { ...this.current.copy, behind: 0 },
      });
    }
  }

  async tools() {
    return this.current.fetched;
  }

  async checkTools() {
    return this.current.fetched;
  }
}
