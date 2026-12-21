import type { Order } from "../control.ts";
import type { RunMode } from "../runner.ts";
import type { StandIns } from "../standins.ts";

/** What a source calls each thing in its envelope; the first name that is there counts. */
export interface Names {
  flowId: string;
  flowVersion: string;
  packVersion?: string;
  runId?: string;
  parentRunId?: string;
  stage: readonly string[];
  action: string;
  occurrence: string;
  outputs: readonly string[];
  /** The event types it has besides those every source has. */
  types: readonly string[];
}

/** A recording that was not written as a runner's lines. */
export interface Unpacked {
  lines: readonly Record<string, unknown>[];
  /** It says where the run went, and not how its steps ended. */
  routeOnly: boolean;
}

/** How one source's runner speaks: everything that is not the same for all of them. */
export interface RunnerClient {
  /** The source, as a person knows it. */
  name: string;
  names: Names;
  /** Whether this source's runner wrote the line: how a recording is known for its own. */
  wrote(line: Record<string, unknown>): boolean;
  /** The editor's id of a flow: of a file, and of the one in it when a file holds several. */
  flowId(file: string, part?: string): string;
  /** The file and version in the runner's label of them (`packVersion`), where lines name the part alone. */
  fileOf?(label: string): { file: string; version: string } | null;
  /** What each kind of run does, where it is not what most runners do. */
  says?: Readonly<Partial<Record<RunMode, string>>>;
  /** Why a run of its takes a while to begin. */
  starts?: string;
  /** What a person may be asked to choose from, when any step may ask. */
  choices?: readonly string[];
  /** Its `abort` is an outcome of a stage it stopped before, and never of one it ran. */
  abortsBefore?: true;
  /**
   * A recording in another form that its runner takes, as the lines it would have written; null
   * when the text is its lines. Throws when its runner would refuse it.
   */
  unpack?(text: string): Unpacked | null;
  /** The actions whose result is not their own, so none can stand in for it. */
  noResult?: readonly string[];
  /** The line that gives an order. */
  orderLine(order: Order): string;
  /** What its exit codes say. */
  exits: Readonly<Record<number, string>>;
  /** The code that says a run was aborted, when it has one of its own. */
  abortedExit?: number;
  /** The stand-in results as the file it takes. Throws when it has no way to say one of them. */
  standInsFile(flow: string, standIns: StandIns): string;
}

/** The order as plain words, as Lite and Brain take it. */
export const inWords = (order: Order, between: string): string =>
  order.type === "breakpoints" ? `breakpoints ${order.stages.join(between)}`.trim() : order.type;
