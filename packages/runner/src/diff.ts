import { stableStringify } from "@flow-editor/core";
import { isOver, type Reported, type RunState, type StageRun } from "./state.ts";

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
  /** Everything that differs: stages, the whole run's end, and the others. */
  differences: number;
  /** The stages both ran that ended differently, and those only one of them reached. */
  changed: number;
  absent: number;
  unknown: number;
  /** Part of a run is missing, so finding no difference does not mean there is none. */
  incomplete: boolean;
  /** What is missing of each run. */
  gaps: { a: string[]; b: string[] };
}

/** Whether only one of the two runs reached a stage. */
export const isAbsent = (d: { kind: DiffKind }): boolean =>
  d.kind === "only-a" || d.kind === "only-b";

/** Whether a stage, or the whole run, is known to differ: seen here, or the runner says so. */
export const differs = (d: { kind: DiffKind; reported?: string[] }): boolean =>
  !!d.reported?.length || (d.kind !== "same" && d.kind !== "unknown");

/** The pass a reported difference is about: when the runner does not say which, one that differs. */
function placeOf(passes: readonly StageDiff[], r: Reported): StageDiff | undefined {
  if (r.occurrence !== null) return passes.find((s) => s.occurrence === r.occurrence);
  const fits = (s: StageDiff) =>
    !s.reported && (s.kind === "outcome" || (isAbsent(s) && s.kind !== otherSide[r.only ?? ""]));
  return passes.find(fits) ?? passes[0];
}
/** The kind of a stage the other run does not have. */
const otherSide: Record<string, DiffKind> = { a: "only-b", b: "only-a" };

/** How a stage ended. */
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

/** Whether the run came to an end of its own, which can be compared. */
const endedItself = (s: RunState) => isOver(s) && s.told && s.status !== "aborted";

/** What is missing of a run: what the other one did there cannot be compared. */
function gapsOf(s: RunState): string[] {
  const lines = s.malformed === 1 ? "1 line" : `${s.malformed} lines`;
  return [
    ...(endedItself(s)
      ? []
      : [
          s.status === "aborted"
            ? "it was aborted before its end"
            : "it stops before its run ended",
        ]),
    ...(s.malformed ? [`${lines} of it cannot be read`] : []),
    ...(s.droppedStages ? [`its ${s.droppedStages} oldest steps are no longer kept`] : []),
  ];
}

/**
 * Two runs, stage by stage: each pass of a stage with the same pass in the other. A stage only
 * one of them reached stands where that run reached it. What a run has a gap for is unknown:
 * neither the same nor different. `recording`: `a` is what `b` replayed, so what `b` says about
 * the recording, and its differences from it, count.
 */
export function compareRuns(a: RunState, b: RunState, opts: { recording?: boolean } = {}): RunDiff {
  const inA = passes(a);
  const inB = passes(b);
  const keysA = new Set(inA.map((x) => x.key));
  const byB = new Map(inB.map((x, i) => [x.key, i]));
  const gaps = { a: gapsOf(a), b: gapsOf(b) };
  if (opts.recording && b.recording?.complete === false && !gaps.a.length) {
    gaps.a.push("its runner says that it is not whole");
  }
  const unsure = new Set(opts.recording ? b.recording?.unsure : []);

  const kindOf = (x: StageRun | undefined, y: StageRun | undefined): DiffKind => {
    if (unsure.has(((x ?? y) as StageRun).stage)) return "unknown";
    // It may have been cut off in the middle of the stage.
    const hasX = x && !(gaps.a.length && x.outcome === undefined);
    const hasY = y && !(gaps.b.length && y.outcome === undefined);
    if (!hasX) return x || gaps.a.length ? "unknown" : "only-b";
    if (!hasY) return y || gaps.b.length ? "unknown" : "only-a";
    return ending(x) === ending(y) ? "same" : "outcome";
  };
  const stages: StageDiff[] = [];
  const add = (x: StageRun | undefined, y: StageRun | undefined) => {
    const s = (x ?? y) as StageRun;
    const kind = kindOf(x, y);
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
  const [endA, endB] = [a, b].map((s) => (isOver(s) ? endOf(s) : undefined));
  const run: RunDiff["run"] = {
    kind:
      !endedItself(a) || !endedItself(b) || (opts.recording && b.recording?.complete === false)
        ? "unknown"
        : endOf(a) === endOf(b)
          ? "same"
          : "outcome",
    ...(endA === undefined ? {} : { a: endA }),
    ...(endB === undefined ? {} : { b: endB }),
  };
  const others: string[] = [];
  if (opts.recording) {
    const byStage = new Map<string, StageDiff[]>();
    for (const s of stages) {
      const all = byStage.get(s.stage);
      if (all) all.push(s);
      else byStage.set(s.stage, [s]);
    }
    for (const r of b.reported) {
      if (r.stage === null) {
        if (r.occurrence === null) others.push(r.what);
        else run.reported = [...(run.reported ?? []), r.what];
        continue;
      }
      const at = placeOf(byStage.get(r.stage) ?? [], r);
      if (at) at.reported = [...(at.reported ?? []), r.what];
      else others.push(`${r.stage}: ${r.what}`);
    }
  }
  const different = stages.filter(differs);
  const absent = different.filter(isAbsent).length;
  return {
    stages,
    run,
    others,
    differences: different.length + (differs(run) ? 1 : 0) + others.length,
    changed: different.length - absent,
    absent,
    unknown: [...stages, run].filter((x) => x.kind === "unknown" && !differs(x)).length,
    incomplete: gaps.a.length > 0 || gaps.b.length > 0,
    gaps,
  };
}
