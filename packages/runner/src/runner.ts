import type { Issue, SourceId } from "@flow-editor/core";
import type { Order, OrderName } from "./control.ts";

/** Every kind of run, in the order they are offered. */
export const RUN_MODES = ["dry-run", "sandbox", "replay"] as const;
export type RunMode = (typeof RUN_MODES)[number];

/**
 * What a source's runner can do. Each one declares it, and the Run panel hides the rest: the
 * runners differ, and a new one should not need a change to the panel.
 */
export interface RunnerSupports {
  /** The kinds of run it has, and what it takes in each. */
  modes: Readonly<Partial<Record<RunMode, ModeSupports>>>;
  /** It can be told which engine to be. */
  engine: boolean;
  /** It checks a definition itself ({@link RunnerHost.validate}). */
  validate: boolean;
}

/** What a runner takes in one kind of run. */
export interface ModeSupports {
  orders: readonly OrderName[];
  /** The run is made in a project folder the owner picks. */
  project: boolean;
  /** It takes stand-in results for steps; null when it does not. */
  standIns: StandInSupport | null;
  /** It runs two versions in one go, and marks each line with its side (Brain's replay). */
  versions: boolean;
  /** It needs to be told what starts the flow, and what is answered (Brain's sandbox). */
  script: boolean;
}

/** How a runner takes stand-in results ({@link StandIns}). */
export interface StandInSupport {
  /** One can hold for every visit to a step. */
  everyVisit: boolean;
  /** Each visit can have its own. */
  eachVisit: boolean;
  /** A visit can keep its normal result while a later one has a stand-in. */
  normalVisit: boolean;
  /** A person's answers are given apart from a step's results. Without it, they are a result. */
  answers: boolean;
  /** One replaces the whole result, so its outputs are all there are. */
  whole: boolean;
}

/** What else a runner runs with, such as Lite's Worker, and where it is. */
export interface Used {
  name: string;
  path: string;
}

/** Something a runner does not start without, with the commands that bring it, if there are any. */
export interface Need {
  /** What is wrong, plainly. */
  what: string;
  /** The paths and versions behind it, shown only when asked for. */
  details?: string;
  commands?: readonly string[];
  /** The folder the commands are for. */
  dir?: string;
}

/** Where a runner's program comes from: the owner picked it, it is the release the flows name, which
 * the editor got, or it is built in the source's checkout. */
export type ProgramFrom = "picked" | "release" | "checkout";

/** A release of a runner to download, as the page shows it and asks for it. */
export interface RunnerGet {
  repository: string;
  commit: string;
  /** Its archive, as the release lists it, and its size in bytes. */
  asset: number;
  size: number;
}

/** How getting an older release's tools goes, before its first run on this computer. */
export type ToolsProgress =
  | { state: "getting"; done: number; total: number }
  | { state: "ready" }
  /** What npm said, for the details. */
  | { state: "failed"; details: string };

/** Whether a source's flows can be run here. */
export type RunnerStatus =
  | {
      state: "ready";
      /** It only acts out a run: no step really runs, and everything it shows is made up. */
      simulated: boolean;
      supports: RunnerSupports;
      /** Where the program is, and where it comes from. */
      program?: { path: string; from: ProgramFrom; version?: string; uses?: readonly Used[] };
      /** What an older release of Lite's runner downloads once before its first run: about how
       * many bytes. */
      tools?: { bytes: number };
    }
  /**
   * The checkout has no runner (yet). `picked`: the program the owner picked is not one, and
   * `instead` is what letting go of it goes back to. `needs`: what is missing of a runner the editor
   * knows how to start. `from`: where the runner that is missing was to come from; a release is
   * none a person can build or install, so it can only be got (`get`) or tried again. `details`:
   * what is behind `why`, shown only when asked for.
   */
  | {
      state: "missing";
      why: string;
      details?: string;
      get?: RunnerGet;
      issue?: string;
      picked?: string;
      instead?: Exclude<ProgramFrom, "picked">;
      from?: ProgramFrom;
      needs?: readonly Need[];
    }
  /** There is one, and it does not run on this system. */
  | { state: "unavailable"; why: string };

/** A folder or file the owner picked. The host keeps the path; the page only names the pick. */
export interface Picked {
  id: string;
  /** Where it is, to show. */
  path: string;
}

/** A recorded run the owner picked, with its text. */
export interface PickedRecording extends Picked {
  text: string;
}

interface AnyRequest {
  mode: RunMode;
  /** The definition's whole text, so that unsaved edits run. */
  definition: string;
  /** A second version to run in the same go, where the runner does ({@link ModeSupports}). */
  against?: string;
  engine?: number;
  /** The stages to pause before. */
  breakpoints: readonly string[];
  /** Pause before every stage. */
  step: boolean;
  /** The {@link Picked} project. */
  project?: string;
  /** `replay`: the {@link PickedRecording}. */
  recording?: string;
  /** The stand-in results, as the file this runner takes (`toRunnerFile`). */
  standIns?: string;
}

/** What starts a flow in a sandbox, and what it is answered each time it asks, in turn. */
export interface SandboxScript {
  start: Record<string, unknown>;
  replies: readonly Record<string, unknown>[];
}

/** What to run. Each source has something of its own to say. */
export type RunRequest =
  | (AnyRequest & { source: "desktop" })
  /** The definition is a pack, and this is the playbook in it. */
  | (AnyRequest & { source: "lite"; workflow: string })
  | (AnyRequest & { source: "brain"; script?: SandboxScript });

/** A run that was started: what it is, for as long as it is shown. */
export interface Started {
  simulated: boolean;
  supports: RunnerSupports;
}

/** What comes back from a run, in order. `cut`: a line longer than the host passes on. */
export type RunOutput =
  | { kind: "line"; text: string }
  | { kind: "stderr"; text: string }
  | { kind: "cut"; bytes: number }
  | { kind: "note"; text: string }
  | { kind: "exit"; code: number | null };

/** What a runner says about a definition it checked, next to the editor's own live checks. */
export interface ValidateResult {
  ok: boolean;
  issues: Pick<Issue, "code" | "severity" | "message" | "nodeId" | "pointer">[];
}

/**
 * A source's runner, on the machine. The host finds and starts the program: the page gives it no
 * path and no argument of its own. One run goes at a time.
 */
export interface RunnerHost {
  runnerStatus(source: SourceId): Promise<RunnerStatus>;
  /** Asks for the project of a dry run; null when the owner cancels. */
  pickProject(): Promise<Picked | null>;
  /** Asks for a recorded events file; null when cancelled. */
  pickRecording(): Promise<PickedRecording | null>;
  /** Asks where to save stand-in results, and writes them; the path, or null when cancelled. */
  saveStandIns(suggestedName: string, text: string): Promise<string | null>;
  /** Asks for a saved file of them; null when cancelled. */
  openStandIns(): Promise<{ path: string; text: string } | null>;
  /**
   * Asks for a source's runner, when it is not where its checkout has it: the host keeps the
   * path. False when cancelled. `forgetRunner` goes back to the checkout's own.
   */
  pickRunner(source: SourceId): Promise<boolean>;
  forgetRunner(source: SourceId): Promise<void>;
  /** Downloads the release a status offered (`get`), once. Fails with why it could not. */
  getRunner?(source: SourceId, get: RunnerGet): Promise<void>;
  /** How many bytes of it have come, while it is being downloaded; null otherwise. */
  readRunner?(source: SourceId): Promise<number | null>;
  /** How many times getting them was stopped: what a start is made under. */
  toolsEpoch?(source: SourceId): Promise<number>;
  /**
   * Starts getting what an older release of the runner gets before its first run, unless it was
   * stopped since `since` ({@link toolsEpoch} as the start began): then nothing starts.
   */
  getTools?(source: SourceId, since: number): Promise<void>;
  /** How getting them goes, waiting a while for something new. */
  readTools?(source: SourceId): Promise<ToolsProgress>;
  /** Stops getting them: npm and all it started, letting go of what it held. */
  stopTools?(source: SourceId): Promise<void>;
  /** Takes the one place for a run; its id. From then on {@link stopRun} ends whatever comes. */
  reserveRun(): Promise<number>;
  /** Starts the run in the place taken. Fails when it was stopped meanwhile. */
  startRun(run: number, request: RunRequest): Promise<Started>;
  /** What came since the last call, waiting a while for something; ends with an `exit`. */
  readRun(run: number): Promise<RunOutput[]>;
  /** Gives the runner an order; the line it was given, once that is written. */
  sendOrder(run: number, order: Order): Promise<string>;
  /** Stops the run, started or not, with all it started. Done once it has ended. */
  stopRun(run: number): Promise<void>;
  /**
   * Checks a definition with the source's own runner. Not built: Desktop's checks move there
   * with tamma-desktop#963, and will stand next to the editor's live ones.
   */
  validate?(source: SourceId, definition: string): Promise<ValidateResult>;
}
