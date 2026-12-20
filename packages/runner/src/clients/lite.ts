import type { Answer, PerVisit, Result } from "../standins.ts";
import { inWords, type RunnerClient } from "./client.ts";
import { isLine, unpack } from "./liteLog.ts";

/** Each visit's own, since its runner has no way to say "every visit". */
function visitsOf<T>(step: string, of: PerVisit<T> | undefined): readonly T[] | null {
  if (!of) return null;
  if ("every" in of) {
    throw new Error(`${step}: Lite's runner takes results visit by visit, not for every visit`);
  }
  return of.visits;
}

/** Lite's runner, `tamma-brain-flows run` (tamma-brain's docs/FLOW-RUNNER.md). */
export const lite: RunnerClient = {
  name: "Lite",
  names: {
    flowId: "flow_id",
    flowVersion: "flow_version",
    packVersion: "pack_version",
    runId: "run_id",
    parentRunId: "parent_run_id",
    stage: ["stage_id", "stage"],
    action: "kind",
    occurrence: "visit",
    outputs: ["receipt", "children", "outputs"],
    types: [
      "flow.resolved",
      "wait.started",
      "wait.answered",
      "control.rejected",
      "replay.difference",
      "replay.finished",
    ],
  },
  wrote: isLine,
  unpack,
  // It takes its orders between two steps.
  abortsBefore: true,
  // A flow is a playbook of a pack, and its id is both. The runner's lines name the playbook.
  flowId: (file, part) => (part === undefined ? file : `${file}/${part}`),
  fileOf(label) {
    const at = label.indexOf("@");
    return at > 0 ? { file: label.slice(0, at), version: label.slice(at + 1) } : null;
  },
  says: {
    "dry-run":
      "On a gateway of its own on this computer, where every step passes: no step's work is done.",
    sandbox:
      "On a gateway of its own on this computer, with the stand-in results below. Every other step passes.",
  },
  starts:
    "Its gateway starts first. That takes some seconds, and longer the first time, when npx fetches wrangler.",
  choices: ["approve", "deny", "retry", "resume", "repair", "abort"],
  // Its children decide.
  noResult: ["fanout"],
  orderLine: (order) => inWords(order, ","),
  exits: {
    0: "finished",
    1: "finished, with differences from the recording",
    2: "could not run the flow",
    3: "was aborted",
  },
  abortedExit: 3,
  /** Results and answers are lists of their own: a step may ask once and act twice. */
  standInsFile(_, standIns) {
    const stages: Record<string, unknown[]> = {};
    const waits: Record<string, unknown[]> = {};
    for (const [step, of] of standIns) {
      const results = visitsOf<Result>(step, of.results);
      const answers = visitsOf<Answer>(step, of.answers);
      if (results) {
        stages[step] = results.map((r, i) => {
          if ((r.outcome === undefined) === (r.outputs === undefined)) {
            throw new Error(
              `${step}, visit ${i + 1}: Lite's runner needs either an outcome or a whole receipt`,
            );
          }
          return r.outcome === undefined ? { receipt: r.outputs } : { outcome: r.outcome };
        });
      }
      if (answers) {
        waits[step] = answers.map((a, i) => {
          if (a.choice === undefined) {
            throw new Error(`${step}, answer ${i + 1}: Lite's runner needs the option picked`);
          }
          return { choice: a.choice, ...(a.answer === undefined ? {} : { answer: a.answer }) };
        });
      }
    }
    return `${JSON.stringify({ schema: "tamma.flow-receipts.v1", stages, waits }, null, 2)}\n`;
  },
};
