/** What publishing needs from the machine; the names are those of the Tauri host's `publish`. */

/** A version to publish. */
export interface ChosenVersion {
  /** The path from the checkout's root, with `/`. */
  file: string;
  id: string;
  version: string;
  /** The text that was checked: the host refuses a file that has another one by now. */
  text: string;
  note: string;
  /** What changed since the published version before it, in words, for the review. */
  changes: string[];
}

export interface PublishRequest {
  /** What changes, for the title. */
  summary: string;
  /** The first gives the pull request its name. */
  flows: ChosenVersion[];
  /** The agent to review with, from now on; else the one chosen before, or the first ready one. */
  agent?: string;
  /**
   * What a review needs to judge them, each with its name: the schema, and what they name of the
   * catalog.
   */
  reference: [name: string, text: string][];
}

export type PublishStep = "tools" | "sign-in" | "fetch" | "check" | "review" | "push" | "open";

/** A check in a product's repository: at its released commit, or at its `main`. */
export interface ProductCheck {
  source: string;
  repository: string;
  product: string;
  /** The product's commit. */
  commit: string;
  status: string;
}

/** A coding agent on this computer that can review. */
export interface ReviewAgent {
  id: string;
  name: string;
  /** Why it cannot be used now. */
  why: string | null;
  /** It is the one that the person chose. */
  chosen: boolean;
  /**
   * It will also have personal instructions of the person's, from a file that no option of it leaves
   * out. They are told so; what is in it is not read.
   */
  personal: boolean;
}

/** A file, by its contents. */
export interface FileHash {
  path: string;
  sha256: string;
}

export interface ReviewFinding {
  file: string;
  /** Where in the file, as a JSON pointer. */
  pointer: string | null;
  /** Only what must be fixed holds the publish. */
  severity: "must_fix" | "note";
  message: string;
  /** What to change. */
  change: string;
  /** An earlier review found it, and the file has not changed since. */
  earlier: boolean;
}

export interface PublishReview {
  /** The agent that made it, its name with its version, and its model. */
  agent: string | null;
  name: string | null;
  model: string | null;
  /** The agent had personal instructions of the person's as well. */
  personal: boolean;
  /** Why there is no review that counts; null when there is one. */
  why: string | null;
  /** What the agent itself said when it failed. It may quote anything: only to be shown here. */
  details: string[];
  /** What was reviewed. */
  files: FileHash[];
  findings: ReviewFinding[];
  /** What an earlier review found, and this one no longer, in a file that has changed since. */
  fixed: ReviewFinding[];
  /**
   * Why nothing goes out with it, whatever is said, until it is reviewed again: what earlier
   * reviews found could not be read.
   */
  history?: string | null;
}

/** What the person says of the review with their yes. */
export interface ReviewAnswers {
  /** Why a finding, by its place in the list, is published as it is. */
  kept: { finding: number; reason: string }[];
}

/** An open pull request that has some of the files too. */
export interface OtherPull {
  number: number;
  title: string;
  /** Not when it has too many files to read them all. */
  sure: boolean;
}

/** All that is about to be sent. */
export interface PublishPlan {
  /** Which question it is: a yes is to this one. */
  ask: number;
  account: string;
  /** Who was signed in when this was asked before, when that was somebody else. */
  was: string | null;
  repository: string;
  author: string;
  commit: string;
  branch: string;
  title: string;
  body: string;
  files: string[];
  /** The folder of `flows.json` of each. */
  folders: string[];
  checks: ProductCheck[];
  review: PublishReview;
  /** The version of each flow that `main` has before this one. */
  before: (FileHash | null)[];
  others: OtherPull[];
  /** `main` moved since the last yes, so everything was checked again. */
  moved: boolean;
  /** The branch is there already, and only the pull request is to be opened. */
  pushed: boolean;
  /** Whether GitHub was told to open its pull request. It may have been, when this is not said. */
  attempted?: boolean | null;
  /** Why nothing more is known of what was left than its commit: its note cannot be used. */
  broken: string | null;
  /** Which note this was read from, to forget that one only; none when it cannot be read now. */
  mark?: string | null;
}

export interface PublishReport {
  /** Each starts with the file it is about, when it is about one. */
  problems: string[];
  checks: ProductCheck[];
}

export interface PullRef {
  number: number;
  url: string;
}

/**
 * What is known of the pull request when a publish did not end well: there is none, there may be
 * one, or nothing was tried because another editor is publishing.
 */
export type PublishFate = "not-opened" | "unknown" | "busy";

/** Why a publish did not end well. */
export interface PublishFailure {
  state: "failed";
  step: PublishStep;
  message: string;
  /** Not opened, when it is left out. */
  fate?: PublishFate;
  /** The pull request that the branch has, when one is known. */
  pull?: PullRef | null;
  missing: { name: string; why: string }[];
  report: PublishReport | null;
  /** The last lines of the check. */
  log: string[];
}

/** What a pull request has, next to what was reviewed. */
export type PullContents = "reviewed" | "other" | "unknown";

export interface PublishOpened {
  state: "opened";
  pull: PullRef;
  /** How GitHub has it. */
  standing: "open" | "merged" | "closed";
  /** What it was opened with, by what GitHub answered to that. */
  opened: PullContents;
  now: PullContents;
  /** Why it could not be noted on this computer, and so is not followed. */
  unnoted?: string | null;
}

export type PublishState =
  | { state: "working"; step: PublishStep; said: string | null }
  | { state: "confirm"; plan: PublishPlan }
  | PublishOpened
  /** Nothing was sent: an open pull request has the same files already. */
  | { state: "exists"; pull: PullRef }
  /** What was left is cleared up: its branch is not on GitHub any more, or it was done before. */
  | { state: "settled"; how: "taken-back" | "already" }
  | PublishFailure
  | { state: "cancelled" };

/** A check of a pull request on GitHub. */
export interface PullCheck {
  name: string;
  /** Skipped when it did not run, or says neither yes nor no. */
  passed: "yes" | "no" | "not-yet" | "skipped";
  url: string | null;
}

export type MergeStage =
  | {
      stage: "waiting";
      /** What for; null before the first look. */
      why: string | null;
      /** It waits for people on GitHub: for a repair, its reviews, or somebody who merges it. */
      blocked: boolean;
      /** GitHub could not be asked, or did not say it clearly: `why` is what went wrong. */
      unknown?: boolean;
      checks: PullCheck[];
    }
  /** With the commit on `main`. */
  | { stage: "merged"; merged: string }
  /** With `again` it can go on as it is, else it is to be published again. */
  | { stage: "stopped"; why: string; again: boolean };

/** A pull request that the person said yes to. People merge it on GitHub: the app never does. */
export type PublishMerge = MergeStage & {
  pull: number;
  url: string;
  account: string;
  branch: string;
  /** The one that was reviewed. */
  commit: string;
  /** The one that it was opened with, and the one that it has now; none when that is not known. */
  opened?: string | null;
  head?: string | null;
  files: FileHash[];
  /** How many times an earlier version of the app took `main` in. */
  updates: number;
};

export interface PublishInfo {
  repository: string;
  /** The folders of `flows.json` that take no flows from here for now, and why. */
  holds: { folder: string; why: string }[];
}

/** The run that deploys a merge, as GitHub has it, and the text of its report. */
export interface DeployAnswer {
  run: {
    id?: number;
    run_attempt?: number;
    status?: string;
    conclusion?: string | null;
    html_url?: string;
  } | null;
  /** None when the run has none, or when it is the one the page has. */
  report: string | null;
}

export type MergeOrder = "stop" | "resume" | "forget";

/** A page of the flows repository on GitHub. */
export type PublishPage = "pull" | "run" | "branches";

export interface PublishHost {
  /** How long to wait between two readings, when that is not the usual time. */
  readonly pauseMs?: number;
  info(): Promise<PublishInfo>;
  /** Starts to publish from the flows checkout at `checkout`; the number to ask with. */
  start(checkout: string, request: PublishRequest): Promise<number>;
  read(job: number): Promise<PublishState>;
  /**
   * The person's yes to the question with this number: it is sent, and its pull
   * request opened. Nothing is sent before.
   */
  confirm(job: number, ask: number, answers: ReviewAnswers): Promise<void>;
  /** The agents that can review, and why one cannot now. */
  agents(): Promise<ReviewAgent[]>;
  /** Another review, by this agent from now on, before the question is asked again. */
  review(job: number, ask: number, agent: string): Promise<void>;
  /** What was published and not forgotten, and how far each has come. */
  merges(): Promise<PublishMerge[]>;
  /**
   * Watches a pull request no more, goes on with one that was stopped, or forgets one that is
   * merged or stopped, or whose record is damaged. GitHub is not told.
   */
  tellMerge(pull: number, how: MergeOrder): Promise<void>;
  /** Stops it and removes what it made; refused once the branch is being sent. */
  cancel(job: number): Promise<void>;
  /** What earlier publishes left in the repository: a branch, and no pull request that is known. */
  unfinished(): Promise<PublishPlan[]>;
  /**
   * Clears up what was left, by what GitHub has: its pull request is followed when there is one.
   * Its branch is taken back only when no pull request was asked for. Nothing is opened.
   */
  finish(commit: string): Promise<number>;
  /**
   * Removes the note of something that was left from this computer, when it is still the one with
   * this `mark`. GitHub is neither asked nor told.
   */
  forget(commit: string, mark: string): Promise<void>;
  /** The pull requests the version may be in and the latest deploys, as GitHub answers. */
  progress(folder: string, id: string, version: string, file: string): Promise<unknown>;
  /** The latest deploy run of a commit of `main`. The page has the report of `have`, `id/attempt`. */
  deploy(commit: string, have: string | null): Promise<DeployAnswer>;
  /** Shows a page in the browser. The number is that of the pull request or the run. */
  open(what: PublishPage, number: number): Promise<void>;
}
