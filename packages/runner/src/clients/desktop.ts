import type { Result } from "../standins.ts";
import { asText } from "../values.ts";
import type { RunnerClient } from "./client.ts";

/** Desktop's runner, `tamma flow`, as tamma-desktop#963 settled it. */
export const desktop: RunnerClient = {
  name: "Desktop",
  names: {
    flowId: "flowId",
    flowVersion: "flowVersion",
    runId: "runId",
    parentRunId: "parentRunId",
    stage: ["stageId"],
    action: "action",
    occurrence: "occurrence",
    outputs: ["outputs"],
    types: [],
  },
  wrote: (line) => asText(line.flowId) !== undefined,
  flowId: (file) => file,
  // `step` and `abort` are assumed to have the form of the others, which are settled.
  orderLine: (order) =>
    JSON.stringify(
      order.type === "breakpoints"
        ? { control: order.type, stageIds: order.stages }
        : { control: order.type },
    ),
  exits: {
    0: "ended",
    1: "ended, with differences from the recording",
    2: "could not run the flow, or was stopped",
  },
  /** One whole result for each step: there is no other for a later visit. */
  standInsFile(flow, standIns) {
    const whole = ([key, of]: [string, { results?: unknown }]) => {
      const step = key.startsWith(`${flow}/`) ? key.slice(flow.length + 1) : key;
      const results = of.results as { every: Result } | { visits: unknown } | undefined;
      if (!results) throw new Error(`${step}: Desktop's runner takes a result, not an answer`);
      if (!("every" in results)) {
        throw new Error(`${step}: Desktop's runner takes one result, not one for each visit`);
      }
      const { outcome, outputs } = results.every;
      if (outcome === undefined) throw new Error(`${step}: choose the outcome of its result`);
      return [step, { outcome, output: outputs ?? {} }];
    };
    return `${JSON.stringify(Object.fromEntries([...standIns].map(whole)), null, 2)}\n`;
  },
};
