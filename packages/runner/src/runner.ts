import type { Issue, SourceId } from "@flow-editor/core";
import type { Order, OrderName } from "./control.ts";

export type RunMode = "dry-run" | "sandbox" | "replay";

/**
 * What a source's runner can do. Each one declares it, and the Run panel hides the rest: the
 * runners differ, and a new one should not need a change to the panel.
 */
export interface RunnerSupports {
  modes: readonly RunMode[];
  orders: readonly OrderName[];
  /** A dry run is made in a project folder the owner picks. */
  project: boolean;
  /** It can be told which engine to be. */
  engine: boolean;
  /** It takes stand-in results for steps; null when it does not. */
  standIns: StandInSupport | null;
  /** It checks a definition itself ({@link RunnerHost.validate}). */
  validate: boolean;
}

/** How a runner takes stand-in results ({@link StandIns}). */
export interface StandInSupport {
  /** The runs it takes them in. */
  modes: readonly RunMode[];
  /** One can hold for every visit to a step, not only visit by visit. */
  everyVisit: boolean;
  /** A visit can keep its normal result while a later one has a stand-in. */
  normalVisit: boolean;
}

/** Whether a source's flows can be run here. */
export type RunnerStatus =
  | {
      state: "ready";
      /** It only acts out a run: no step really runs, and everything it shows is made up. */
      simulated: boolean;
      supports: RunnerSupports;
    }
  /** The checkout has no runner (yet). */
  | { state: "missing"; why: string; issue?: string }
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

export interface RunRequest {
  source: SourceId;
  mode: RunMode;
  /** The definition's whole text, so that unsaved edits run. */
  definition: string;
  engine?: number;
  /** The stages to pause before. */
  breakpoints: readonly string[];
  /** Pause before every stage. */
  step: boolean;
  /** `dry-run`: the {@link Picked} project. */
  project?: string;
  /** `replay`: the {@link PickedRecording}. */
  recording?: string;
  /** The stand-in results, as the file this runner takes (`toRunnerFile`). */
  standIns?: string;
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
  /** Starts a run; its id. */
  startRun(request: RunRequest): Promise<number>;
  /** What came since the last call, waiting a while for something; ends with an `exit`. */
  readRun(run: number): Promise<RunOutput[]>;
  sendOrder(run: number, order: Order): Promise<void>;
  /**
   * Checks a definition with the source's own runner. Not built: Desktop's checks move there
   * with tamma-desktop#963, and will stand next to the editor's live ones.
   */
  validate?(source: SourceId, definition: string): Promise<ValidateResult>;
}
