import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { RunMarks, StepMark } from "./marks.tsx";
import { comparisonOf, type RunSession, type RunSessionState } from "./session.ts";

/** The session's current state; re-renders on every change. */
export function useRunSession(session: RunSession): RunSessionState {
  return useSyncExternalStore(session.subscribe, session.getState, session.getState);
}

const NONE: ReadonlyMap<string, StepMark> = new Map();

/** What the graph of the open flow shows of the run shown; null while nothing is to be shown. */
export function useRunMarks(
  session: RunSession,
  flowId: string | undefined,
  shown: boolean,
): RunMarks | null {
  const s = useRunSession(session);
  const run = s.runs.find((r) => r.id === s.shown);
  // A run that goes on is followed in the graph, whatever the side panel shows.
  const on = (shown && s.status?.state === "ready") || (s.going !== null && s.going === s.shown);
  const steps = useMemo(() => {
    if (!run || run.flowId !== flowId) return NONE;
    const state = run.parts.at(-1)!.state;
    const differ = new Set(
      comparisonOf(run)
        ?.diff.stages.filter(
          (d) =>
            d.flowId === flowId &&
            d.kind !== "unknown" &&
            (d.kind !== "same" || d.reported?.length),
        )
        .map((d) => d.stage),
    );
    const marks = new Map<string, StepMark>();
    for (const x of state.stages) {
      if (x.flowId !== flowId) continue;
      marks.set(x.stage, {
        status: x.status,
        passes: (marks.get(x.stage)?.passes ?? 0) + 1,
        differs: differ.has(x.stage),
      });
    }
    // Only the other run reached these.
    for (const stage of differ) {
      if (!marks.has(stage)) marks.set(stage, { status: "not-run", passes: 0, differs: true });
    }
    return marks;
  }, [run, flowId]);
  const breakpoints = flowId === undefined ? undefined : s.breakpoints.get(flowId);
  const onBreakpoint = useCallback(
    (stage: string) => {
      if (flowId !== undefined) session.toggleBreakpoint(flowId, stage);
    },
    [session, flowId],
  );
  return useMemo(
    () =>
      on && flowId !== undefined
        ? { steps, breakpoints: breakpoints ?? new Set<string>(), onBreakpoint }
        : null,
    [on, flowId, steps, breakpoints, onBreakpoint],
  );
}
