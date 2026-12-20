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
}

export interface PublishRequest {
  /** What changes, for the title. */
  summary: string;
  /** The first gives the pull request its name. */
  flows: ChosenVersion[];
}

export type PublishStep = "tools" | "sign-in" | "fetch" | "check" | "push" | "open";

/** A check in a product's repository: at its released commit, or at its `main`. */
export interface ProductCheck {
  source: string;
  repository: string;
  product: string;
  /** The product's commit. */
  commit: string;
  status: string;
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
  checks: ProductCheck[];
  others: OtherPull[];
  /** `main` moved since the last yes, so everything was checked again. */
  moved: boolean;
  /** The branch is there already, and only the pull request is to be opened. */
  pushed: boolean;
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

/** Why nothing was published. */
export interface PublishFailure {
  state: "failed";
  step: PublishStep;
  message: string;
  missing: { name: string; why: string }[];
  report: PublishReport | null;
  /** The last lines of the check. */
  log: string[];
}

export type PublishState =
  | { state: "working"; step: PublishStep; said: string | null }
  | { state: "confirm"; plan: PublishPlan }
  | { state: "opened"; pull: PullRef; already: boolean }
  | PublishFailure
  | { state: "cancelled" };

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

export interface PublishHost {
  /** How long to wait between two readings, when that is not the usual time. */
  readonly pauseMs?: number;
  info(): Promise<PublishInfo>;
  /** Starts to publish from the flows checkout at `checkout`; the number to ask with. */
  start(checkout: string, request: PublishRequest): Promise<number>;
  read(job: number): Promise<PublishState>;
  /** The person's yes to the question with this number. Nothing is sent before. */
  confirm(job: number, ask: number): Promise<void>;
  /** Stops it and removes what it made; refused once the branch is being sent. */
  cancel(job: number): Promise<void>;
  /** What earlier publishes left in the repository: a branch without a pull request. */
  unfinished(): Promise<PublishPlan[]>;
  /** Opens the pull request of what was left, after another yes, or removes its branch. */
  finish(commit: string, how: "open" | "remove"): Promise<number>;
  /** The pull requests the version may be in and the latest deploys, as GitHub answers. */
  progress(folder: string, id: string, version: string, file: string): Promise<unknown>;
  /** The latest deploy run of a commit of `main`. The page has the report of `have`, `id/attempt`. */
  deploy(commit: string, have: string | null): Promise<DeployAnswer>;
  /** Shows a pull request or a deploy run in the browser. */
  open(what: "pull" | "run", number: number): Promise<void>;
}
