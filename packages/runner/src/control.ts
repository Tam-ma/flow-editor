import type { SourceId } from "@flow-editor/core";

/** An order to a running flow. */
export type OrderName = "resume" | "step" | "pause" | "abort" | "breakpoints";

export type Order =
  | { type: "resume" | "step" | "pause" | "abort" }
  | { type: "breakpoints"; stages: readonly string[] };

/** A stage id that can be sent: one word that no runner reads as a list or an option. */
export const isSendable = (stage: string): boolean => /^[^\s,-][^\s,]*$/.test(stage);

/** The line that gives the order, the way the source's runner reads it. */
export function controlLine(source: SourceId, order: Order): string {
  if (order.type !== "breakpoints") return order.type;
  const bad = order.stages.find((s) => !isSendable(s));
  if (bad !== undefined) {
    throw new Error(`a breakpoint cannot be set on "${bad}": the runner would misread its id`);
  }
  return ["breakpoints", order.stages.join(source === "lite" ? "," : " ")].join(" ").trim();
}

/** The exit codes each source wrote down. Desktop's are not (tamma-desktop#963). */
const EXITS: Partial<Record<SourceId, Record<number, string>>> = {
  lite: {
    0: "finished",
    1: "finished, with differences from the recording",
    2: "could not run the flow",
    3: "was aborted",
  },
  brain: {
    0: "finished",
    1: "finished, with differences from the recording",
    2: "could not read what it was given",
    3: "needs a newer engine",
    4: "ended, but the run did not finish",
  },
};

/** What the runner's exit code says; null when it was killed. */
export function exitMeaning(source: SourceId, code: number | null): string {
  if (code === null) return "was stopped";
  return EXITS[source]?.[code] ?? (code === 0 ? "finished" : `ended with code ${code}`);
}

/** Whether the code says the run was aborted. */
export const isAbortedExit = (source: SourceId, code: number | null): boolean =>
  source === "lite" && code === 3;
