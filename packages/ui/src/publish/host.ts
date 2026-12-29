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
  /** The agent to review with, from now on: the one that is shown. Without one nobody reviews it. */
  agent?: string;
  /**
   * What a review needs to judge them, each with its name: the schema, and what they name of the
   * catalog.
   */
  reference: [name: string, text: string][];
}

export type PublishStep =
  "tools" | "sign-in" | "fetch" | "check" | "review" | "prepare" | "push" | "open";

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
  /** The agent that made it, or was to make it; its name with its version, and its model. */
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
}

/** What a review found that must still be fixed: known only for as long as the editor is open. */
export interface OpenPoint {
  file: string;
  /** Where in the file, as a JSON pointer: two may be in the same words. */
  place: string | null;
  message: string;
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
  /** Not when GitHub does not give all its files. */
  sure: boolean;
}

/** All that is about to be sent. */
export interface PublishPlan {
  /** Which question it is: a yes is to this one. */
  ask: number;
  account: string;
  /** Who was signed in when something was published last, when that was somebody else. */
  was: string | null;
  repository: string;
  author: string;
  commit: string;
  branch: string;
  title: string;
  body: string;
  files: string[];
  checks: ProductCheck[];
  review: PublishReview;
  /** The version of each flow that `main` has before this one. */
  before: (FileHash | null)[];
  others: OtherPull[];
  /** `main` moved since the last yes, so everything was checked again. */
  moved: boolean;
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
 * What is known of the pull request when a publish did not end well: there is none; there is none,
 * and its branch may be on GitHub; there may be one, since GitHub was asked and its answer is
 * missing; or nothing was tried because the notes are in use.
 */
export type PublishFate = "not-opened" | "no-pull" | "unknown" | "busy" | "held";

/** Why the note of a publish on this computer is not as it should be. */
export interface Unnoted {
  why: string;
  /** It is as it should be, and the app couldn't confirm that it was saved: it may not last. */
  unsure: boolean;
  /** Nobody can say whether it is as it should be: it could not be read. */
  unread: boolean;
  /** It is as it should be, and an older copy of it is still there. */
  copied?: boolean;
}

/** Why a publish did not end well. */
export interface PublishFailure {
  state: "failed";
  step: PublishStep;
  message: string;
  /** Not opened, when it is left out. */
  fate?: PublishFate;
  /** It was not even started, and the message says why. */
  refused?: boolean;
  /** The host knows nothing of it any more, and `step` is the last one it told of. */
  lost?: boolean;
  missing: { name: string; why: string }[];
  report: PublishReport | null;
  /** The last lines of the check. */
  log: string[];
  /** Why the note on this computer does not say what is known, or is not there as it should be. */
  unnoted?: Unnoted | null;
  /** The branch pointed to a different commit when it stopped. */
  changed?: boolean;
  /** The branch that may be on GitHub, which may have no note. */
  branch?: string | null;
}

/** What a pull request was opened with, next to what was reviewed; or nobody knows. */
export type PullContents = "reviewed" | "other" | "unknown";

export interface PublishOpened {
  state: "opened";
  pull: PullRef;
  /** By what GitHub answered when it was opened. */
  contents: PullContents;
  /** GitHub did not name the account that was said yes to: it named another one, or none. */
  stranger?: boolean;
  /** Why the note on this computer is not as it should be. */
  unnoted?: Unnoted | null;
}

export type PublishState =
  | { state: "working"; step: PublishStep; said: string | null }
  | { state: "confirm"; plan: PublishPlan }
  | PublishOpened
  /**
   * Nothing was sent: the branch of this version is on GitHub already. With its open pull request,
   * when that has the same files.
   */
  | { state: "exists"; branch: string; pull: PullRef | null }
  | PublishFailure
  | { state: "cancelled" };

/** The note of a publish that was started. It is still there, and may not know how that ended. */
export interface PublishNote {
  /** Whose it is: this version's, or an earlier version's, which has two kinds. */
  place: "unfinished" | "publishes" | "merges";
  /** The name of its file, byte by byte: two may be shown alike. Empty for their whole folder. */
  id: string;
  /** The number of the publish it is of, when it says one: two may have the same commit. */
  publish: string | null;
  name: string;
  branch: string | null;
  /** Each version in it, wherever its file is now. */
  versions: { folder: string; id: string; version: string }[];
  /** Why GitHub opened no pull request, when that is known: it refused, or was never asked. */
  never: "refused" | "unasked" | null;
  /** Its pull request, when GitHub named it. */
  pull: number | null;
  /** What that was opened with. */
  contents: PullContents | null;
  /** GitHub did not name the account that was said yes to: it named another one, or none. */
  stranger: boolean;
  /** Its branch pointed to a different commit when the publish stopped. */
  changed?: boolean;
  /**
   * With "no-note", what has its name, or is where their folder belongs, can never be read as one:
   * only the person moves it away.
   */
  broken: "damaged" | "unread" | "no-note" | null;
  /** Where it is when it can't be read; or the lock, when nobody can say who publishes. */
  path: string | null;
  /**
   * The notes are in use now, or nobody can say whether they are. Then nothing is known of how this
   * one ended, and it may go on; or, only with "unknown", that is known, and it can't be forgotten.
   */
  busy: "in-use" | "unknown" | null;
  /** Which text this was read from, to forget that one only; none when it cannot be read now. */
  mark: string | null;
}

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

/**
 * A page of the flows repository on GitHub: a pull request or a run by its number, or all pull
 * requests, open and ended, that a branch has had; those of every branch when none is given.
 */
export type PublishPage =
  [what: "pull" | "run", number: number] | [what: "branch", name: string | null];

export interface PublishNotes {
  /**
   * A publish of this editor goes on, which may still change them. The window knows nothing of it
   * when it was loaded again meanwhile.
   */
  busy: boolean;
  /**
   * No editor could change them while they were read. Else one that is just being written over may be
   * missing.
   */
  sure: boolean;
  notes: PublishNote[];
}

export interface PublishHost {
  /** How long to wait between two readings, when that is not the usual time. */
  readonly pauseMs?: number;
  info(): Promise<PublishInfo>;
  /**
   * Starts to publish from the flows checkout at `checkout`. The window makes the number `job`, and
   * asks the rest with it: one that the host had before is refused.
   */
  start(job: string, checkout: string, request: PublishRequest): Promise<void>;
  read(job: string): Promise<PublishState>;
  /**
   * The person's yes to the question with this number: it is sent, and its pull
   * request opened. Nothing is sent before.
   */
  confirm(job: string, ask: number, answers: ReviewAnswers): Promise<void>;
  /** The agents that can review, and why one cannot now. */
  agents(): Promise<ReviewAgent[]>;
  /** Another review, by this agent from now on, before the question is asked again. */
  review(job: string, ask: number, agent: string): Promise<void>;
  /**
   * Stops it and removes what it made; refused once the branch is being sent. One that was not
   * started is not started later either. Told once more, it answers the same.
   */
  cancel(job: string): Promise<void>;
  /** What must still be fixed. */
  openPoints(): Promise<OpenPoint[]>;
  /** The notes of publishes, with all that holds every publish, and whether one goes on. */
  unfinished(): Promise<PublishNotes>;
  /** The other notes of earlier versions of the app: they hold nothing, and can take long to read. */
  earlier(): Promise<PublishNote[]>;
  /**
   * Removes a note from this computer, when it is still the one with this `mark`. GitHub is
   * neither asked nor told.
   */
  forget(place: PublishNote["place"], name: string, mark: string): Promise<void>;
  /** The pull requests the version may be in and the latest deploys, as GitHub answers. */
  progress(folder: string, id: string, version: string, file: string): Promise<unknown>;
  /** The latest deploy run of a commit of `main`. The page has the report of `have`, `id/attempt`. */
  deploy(commit: string, have: string | null): Promise<DeployAnswer>;
  /** Shows a page in the browser. */
  open(...page: PublishPage): Promise<void>;
}
