import type { Answer, PerVisit, Result } from "../standins.ts";
import { asText } from "../values.ts";
import { inWords, type RunnerClient } from "./client.ts";

/** What `--stubs` takes for one visit: the receipt is merged into the normal one. */
function entry({ outcome, outputs }: Result, { choice, answer }: Answer) {
  const receipt = { ...(outcome === undefined ? {} : { outcome }), ...outputs };
  return {
    ...(Object.keys(receipt).length ? { receipt } : {}),
    ...(choice === undefined ? {} : { choice }),
    ...(answer === undefined ? {} : { answer }),
  };
}

const isEvery = <T>(of: PerVisit<T> | undefined): of is { every: T } => !!of && "every" in of;

/** Brain's runner, for Elsa workflows. The app does not start it yet. */
export const brain: RunnerClient = {
  name: "Brain",
  names: {
    flowId: "flow_id",
    flowVersion: "flow_version",
    stage: ["activity_id", "stage_id"],
    action: "activity_type",
    occurrence: "occurrence",
    outputs: ["outputs"],
    types: [
      "bridge.directive",
      "bridge.fan_in",
      "client.reply",
      "control.accepted",
      "control.rejected",
      "control.aborting",
      "script.mismatch",
    ],
  },
  wrote: (line) => /^tamma\.flow-runner\.event\/v\d+$/.test(asText(line.schema) ?? ""),
  flowId: (file) => file,
  orderLine: (order) => inWords(order, " "),
  exits: {
    0: "finished",
    1: "finished, with differences from the recording",
    2: "could not read what it was given",
    3: "needs a newer engine",
    4: "ended, but the run did not finish",
  },
  /** One entry for each step, or a list with one for each visit: a result and an answer in one. */
  standInsFile(_, standIns) {
    const steps = [...standIns].map(([step, { results, answers }]) => {
      if ((!results || isEvery(results)) && (!answers || isEvery(answers))) {
        return [step, entry(results?.every ?? {}, answers?.every ?? {})];
      }
      if (isEvery(results) || isEvery(answers)) {
        throw new Error(
          `${step}: Brain's runner takes its results and answers both visit by visit, or both for every visit`,
        );
      }
      const r = results?.visits ?? [];
      const a = answers?.visits ?? [];
      const n = Math.max(r.length, a.length);
      return [step, Array.from({ length: n }, (_x, i) => entry(r[i] ?? {}, a[i] ?? {}))];
    });
    return `${JSON.stringify({ steps: Object.fromEntries(steps) }, null, 2)}\n`;
  },
};
