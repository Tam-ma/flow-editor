import type { SourceId } from "@flow-editor/core";
import { parseStream, type RunState, reduceRun, startRun } from "../src/index.ts";

/** A made-up Desktop event line. */
export const desktop = (type: string, rest: Record<string, unknown> = {}) =>
  JSON.stringify({
    schema: "made-up.desktop-run.v1",
    flowId: "sample.review",
    flowVersion: "1.2.0",
    engine: 2,
    type,
    ...rest,
  });

export const lite = (type: string, rest: Record<string, unknown> = {}) =>
  JSON.stringify({
    schema: "tamma.flow-runner.v1",
    flow_id: "sample_pack/greet",
    flow_version: "2.0.0-rc.1",
    pack_version: "2.0.0",
    engine: 2,
    type,
    ...rest,
  });

export const brain = (type: string, rest: Record<string, unknown> = {}) =>
  JSON.stringify({
    schema: "tamma.flow-runner.event/v1",
    seq: 1,
    flow_id: "sample-greeting",
    flow_version: 3,
    engine: "3.5.2",
    type,
    ...rest,
  });

/** The state after the lines have been read. */
export function stateOf(source: SourceId, lines: string[]): RunState {
  return reduceRun(startRun(source), parseStream(source, lines.join("\n")));
}
