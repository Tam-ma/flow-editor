import type { SourceId } from "@flow-editor/core";
import { clientOf } from "./clients/index.ts";
import type { RunMode } from "./runner.ts";

/** An order to a running flow. */
export type OrderName = "resume" | "step" | "pause" | "abort" | "breakpoints";

export type Order =
  | { type: "resume" | "step" | "pause" | "abort" }
  /** Replaces every breakpoint; none clears them. */
  | { type: "breakpoints"; stages: readonly string[] };

/** A stage id that can be sent: one word that no runner reads as a list or an option. */
export const isSendable = (stage: string): boolean => /^[^\s,-][^\s,]*$/.test(stage);

/** The line that gives the order, the way the source's runner reads it. */
export function controlLine(source: SourceId, order: Order): string {
  const bad = order.type === "breakpoints" ? order.stages.find((s) => !isSendable(s)) : undefined;
  if (bad !== undefined) {
    throw new Error(`a breakpoint cannot be set on "${bad}": the runner would misread its id`);
  }
  return clientOf(source).orderLine(order);
}

/** What the runner's exit code says; null when it was killed. */
export function exitMeaning(source: SourceId, code: number | null): string {
  if (code === null) return "was stopped";
  return clientOf(source).exits[code] ?? (code === 0 ? "finished" : `ended with code ${code}`);
}

/** Whether the code says the run was aborted. */
export const isAbortedExit = (source: SourceId, code: number | null): boolean =>
  code !== null && clientOf(source).abortedExit === code;

/** Whether a runner whose run finished ends with this code. A replay's 1 is its differences. */
export const isCleanExit = (code: number | null, mode: RunMode | undefined): boolean =>
  code === 0 || (code === 1 && mode === "replay");
