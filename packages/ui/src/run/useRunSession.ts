import { type SourceId, stableStringify } from "@flow-editor/core";
import { differs, isAbsent } from "@flow-editor/runner";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { RunMarks, StepMark } from "./marks.tsx";
import {
  comparisonOf,
  isSimulated,
  partOf,
  type RunPart,
  type RunRecord,
  type RunSession,
  type RunSessionState,
} from "./session.ts";

/** The session's current state; re-renders on every change. */
export function useRunSession(session: RunSession): RunSessionState {
  return useSyncExternalStore(session.subscribe, session.getState, session.getState);
}

/** The flow that is open, as a run knows it. */
export interface OpenText {
  source: SourceId;
  checkout: string;
  product: string | undefined;
  /** The runner's id of the flow. */
  flowId: string;
  text: string;
}

/** The last texts read: the open flow's, and those of the runs looked at. */
const read = new Map<string, string | null>();
const KEPT = 8;

/** What a definition says, however it is written; null when it cannot be read. */
function meaningOf(text: string): string | null {
  const known = read.get(text);
  if (known !== undefined) return known;
  let says: string | null = null;
  try {
    says = stableStringify(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {}
  read.set(text, says);
  for (const old of read.keys()) {
    if (read.size <= KEPT) break;
    read.delete(old);
  }
  return says;
}

/** Why what a run did cannot be shown on the flow that is open; null when it can. */
export function misfit(run: RunRecord, part: RunPart, open: OpenText): string | null {
  if (run.source !== open.source || run.flowId !== open.flowId) return `it is of ${run.flowId}`;
  if (run.checkout !== open.checkout) return "it was made from another checkout";
  if (run.product !== open.product) return "another product checkout's runner made it";
  const ran = meaningOf(part.definition);
  if (ran === null ? part.definition !== open.text : ran !== meaningOf(open.text)) {
    return `it ran ${part.label}, and the text that is open is another`;
  }
  return null;
}

const NONE: ReadonlyMap<string, StepMark> = new Map();

/** What the graph of the open flow shows of the run shown; null while nothing is to be shown. */
export function useRunMarks(
  session: RunSession,
  open: OpenText | null,
  shown: boolean,
): RunMarks | null {
  const s = useRunSession(session);
  const run = s.runs.find((r) => r.id === s.shown);
  // A run that goes on is followed in the graph, whatever the side panel shows.
  const ready = !!open && session.statusOf(open.source)?.state === "ready";
  const on = (shown && ready) || (s.going !== null && s.going === s.shown);
  const flowId = open?.flowId;
  const part = run ? partOf(run) : undefined;
  const fits = !!run && !!part && !!open && !misfit(run, part, open);
  const steps = useMemo(() => {
    if (!run || !part || !fits) return NONE;
    const differ = new Map<string, "outcome" | "absent">();
    for (const d of comparisonOf(run)?.diff.stages ?? []) {
      if (d.flowId !== flowId || !differs(d)) continue;
      if (!isAbsent(d)) differ.set(d.stage, "outcome");
      else if (!differ.has(d.stage)) differ.set(d.stage, "absent");
    }
    const marks = new Map<string, StepMark>();
    for (const x of part.state.stages) {
      if (x.flowId !== flowId) continue;
      marks.set(x.stage, {
        status: x.status,
        ...(x.outcome === undefined ? {} : { outcome: x.outcome }),
        passes: (marks.get(x.stage)?.passes ?? 0) + 1,
        differs: differ.get(x.stage) ?? null,
      });
    }
    // Only the other run reached these.
    for (const [stage, how] of differ) {
      if (!marks.has(stage)) marks.set(stage, { status: "not-run", passes: 0, differs: how });
    }
    return marks;
  }, [run, part, fits, flowId]);
  const simulated = !!run && isSimulated(run);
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
        ? { steps, simulated, breakpoints: breakpoints ?? new Set<string>(), onBreakpoint }
        : null,
    [on, flowId, steps, simulated, breakpoints, onBreakpoint],
  );
}
