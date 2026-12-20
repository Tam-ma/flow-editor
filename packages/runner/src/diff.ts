import { stableStringify } from "@flow-editor/core";
import { isOver, type RunState, type StageRun } from "./state.ts";

export type DiffKind =
  | "same"
  /** Both ran it, and it ended differently. */
  | "outcome"
  | "only-a"
  | "only-b"
  /** The recording cannot settle it: neither the same nor different. */
  | "unknown";

export interface StageDiff {
  flowId: string;
  stage: string;
  /** Which pass of the stage, from 1. */
  occurrence: number;
  kind: DiffKind;
  /** How it ended in each run that ran it. */
  a?: string;
  b?: string;
  /** The outcomes agree and the outputs do not. */
  outputsDiffer?: boolean;
  /** What the runner itself reports about it. */
  reported?: string[];
}

export interface RunDiff {
  stages: StageDiff[];
  /** How the whole run ended. */
  run: { kind: DiffKind; a?: string; b?: string; reported?: string[] };
  /** Differences the runner reports that belong to no stage shown. */
  others: string[];
  differences: number;
  unknown: number;
  /** The recording stops before its run ended. */
  incomplete: boolean;
}

/** How a stage ended; undefined when it never ran. */
const ending = (s: StageRun): string => s.outcome ?? s.status;

/** The stages that ran, each pass by name. */
function passes(s: RunState): { key: string; at: StageRun }[] {
  // The run ids differ from run to run, so the flow called and its turn stand for them.
  const turn = new Map<string, string>();
  const calls = new Map<string, number>();
  return s.stages
    .filter((x) => x.status !== "not-run")
    .map((x) => {
      let run = turn.get(x.runId);
      if (run === undefined) {
        const n = (calls.get(x.flowId) ?? 0) + 1;
        calls.set(x.flowId, n);
        run = `${x.flowId}#${n}`;
        turn.set(x.runId, run);
      }
      return { key: JSON.stringify([run, x.stage, x.occurrence]), at: x };
    });
}

/**
 * Two runs, stage by stage: each pass of a stage with the same pass in the other. A stage only
 * one of them reached stands where that run reached it. `recording`: `a` is what `b` replayed,
 * so what `b` says about the recording counts, and what the recording does not have is unknown.
 */
export function compareRuns(a: RunState, b: RunState, opts: { recording?: boolean } = {}): RunDiff {
  const inA = passes(a);
  const inB = passes(b);
  const keysA = new Set(inA.map((x) => x.key));
  const byB = new Map(inB.map((x, i) => [x.key, i]));
  const incomplete = !!opts.recording && (!isOver(a) || b.recording?.complete === false);
  const unsure = new Set(opts.recording ? b.recording?.unsure : []);

  const stages: StageDiff[] = [];
  const add = (x: StageRun | undefined, y: StageRun | undefined) => {
    const s = (x ?? y) as StageRun;
    // The recording may have stopped in the middle of the stage.
    const ended = x && !(incomplete && x.outcome === undefined);
    const kind: DiffKind = unsure.has(s.stage)
      ? "unknown"
      : !ended
        ? incomplete
          ? "unknown"
          : "only-b"
        : !y
          ? "only-a"
          : ending(x) === ending(y)
            ? "same"
            : "outcome";
    stages.push({
      flowId: s.flowId,
      stage: s.stage,
      occurrence: s.occurrence,
      kind,
      ...(x ? { a: ending(x) } : {}),
      ...(y ? { b: ending(y) } : {}),
      ...(kind === "same" &&
      stableStringify(x?.outputs ?? null) !== stableStringify(y?.outputs ?? null)
        ? { outputsDiffer: true }
        : {}),
    });
  };
  let next = 0;
  /** The stages only `b` reached, up to its place `to`. */
  const onlyB = (to: number) => {
    for (; next < to; next++) {
      const y = inB[next] as { key: string; at: StageRun };
      if (!keysA.has(y.key)) add(undefined, y.at);
    }
  };
  for (const x of inA) {
    const j = byB.get(x.key);
    if (j !== undefined) onlyB(j);
    add(x.at, j === undefined ? undefined : inB[j]?.at);
  }
  onlyB(inB.length);

  const endOf = (s: RunState) => (s.status === "finished" ? (s.outcome ?? s.status) : s.status);
  const run: RunDiff["run"] = {
    kind: incomplete ? "unknown" : endOf(a) === endOf(b) ? "same" : "outcome",
    a: endOf(a),
    b: endOf(b),
  };
  const others: string[] = [];
  for (const r of b.reported) {
    if (r.stage === null) {
      if (r.occurrence === null) others.push(r.what);
      else run.reported = [...(run.reported ?? []), r.what];
      continue;
    }
    const at = stages.find(
      (s) => s.stage === r.stage && (r.occurrence === null || s.occurrence === r.occurrence),
    );
    if (at) at.reported = [...(at.reported ?? []), r.what];
    else others.push(`${r.stage}: ${r.what}`);
  }
  const differs = (d: { kind: DiffKind; reported?: string[] }) =>
    d.kind !== "unknown" && (d.kind !== "same" || !!d.reported?.length);
  return {
    stages,
    run,
    others,
    differences: stages.filter(differs).length + (differs(run) ? 1 : 0) + others.length,
    unknown: stages.filter((s) => s.kind === "unknown").length + (run.kind === "unknown" ? 1 : 0),
    incomplete,
  };
}
