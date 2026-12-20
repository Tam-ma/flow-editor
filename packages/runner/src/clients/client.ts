import type { Order } from "../control.ts";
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

/** How one source's runner speaks: everything that is not the same for all of them. */
export interface RunnerClient {
  /** The source, as a person knows it. */
  name: string;
  names: Names;
  /** Whether this source's runner wrote the line: how a recording is known for its own. */
  wrote(line: Record<string, unknown>): boolean;
  /** The runner's id of a flow: of a file, and of the one in it when a file holds several. */
  flowId(file: string, part?: string): string;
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
