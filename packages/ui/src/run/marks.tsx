import { type StageStatus, type Verdict, verdictOf } from "@flow-editor/runner";
import { createContext, useContext } from "react";

/** What the run shown says about a step of the graph. */
export interface StepMark {
  status: StageStatus;
  /** How its last pass ended. */
  outcome?: string;
  /** The passes it made. */
  passes: number;
  /** In the run it is compared with it ended otherwise, or only one of the two reached it. */
  differs: "outcome" | "absent" | null;
}

/** What the graph shows of a run: each step's mark, and where it pauses. */
export interface RunMarks {
  steps: ReadonlyMap<string, StepMark>;
  /** The run was only acted out. */
  simulated: boolean;
  breakpoints: ReadonlySet<string>;
  onBreakpoint: (stage: string) => void;
}

/** Null while the Run panel is closed: the graph is then only the flow. */
export const RunMarksContext = createContext<RunMarks | null>(null);

const SIGN: Record<StageStatus, { glyph: string; says: string }> = {
  running: { glyph: "▶", says: "running" },
  paused: { glyph: "❚❚", says: "paused before it runs" },
  waiting: { glyph: "…", says: "waiting for a person" },
  finished: { glyph: "✓", says: "finished" },
  stopped: { glyph: "■", says: "stopped" },
  "not-run": { glyph: "–", says: "did not run" },
};

const DIFFERS = {
  outcome: { name: "differs", says: "Ended otherwise in the run compared with" },
  absent: { name: "absent", says: "Only one of the runs compared reached it" },
} as const;

/** Above a graph with the results of a run that was only acted out: that they are made up. */
export function SimulatedBadge() {
  const marks = useContext(RunMarksContext);
  if (!marks?.simulated || !marks.steps.size) return null;
  return (
    <span
      className="graph-simulated"
      role="note"
      title="No step really ran: the results in the graph are made up"
      data-testid="graph-simulated"
    >
      Simulated<span className="run-word"> run</span>
    </span>
  );
}

/** How a step that ended shows it: in its shape, and not by its colour alone. */
const ENDED: Record<Verdict, string> = { good: "✓", bad: "✕", open: "!" };

/** The sign of a step: where it is, or how it ended. */
export function signOf(status: StageStatus, outcome?: string) {
  if (status !== "finished") return { ...SIGN[status], className: status };
  const verdict = verdictOf(outcome);
  return {
    glyph: ENDED[verdict],
    says: outcome === undefined ? SIGN.finished.says : `ended ${outcome}`,
    className: verdict === "good" ? status : `${status} ${verdict}`,
  };
}

/** A step's class for the run shown, and its place in it. */
export const useStepMark = (stage: string): { mark: StepMark | undefined; className: string } => {
  const mark = useContext(RunMarksContext)?.steps.get(stage);
  const className = mark
    ? `ran-${mark.status}${mark.differs === "outcome" ? " ran-differs" : ""}`
    : "";
  return { mark, className };
};

/** On a step: where it is in the run, and the breakpoint before it. */
export function StepRunMarks(props: { stage: string }) {
  const marks = useContext(RunMarksContext);
  if (!marks) return null;
  const mark = marks.steps.get(props.stage);
  const sign = mark && signOf(mark.status, mark.outcome);
  const set = marks.breakpoints.has(props.stage);
  return (
    <>
      <button
        type="button"
        className={set ? "breakpoint set nopan" : "breakpoint nopan"}
        aria-label={`Breakpoint before ${props.stage}`}
        aria-pressed={set}
        title={set ? "Clear the breakpoint" : "Pause before this step"}
        data-testid={`breakpoint-${props.stage}`}
        onClick={(e) => {
          e.stopPropagation();
          marks.onBreakpoint(props.stage);
        }}
      >
        <span aria-hidden />
      </button>
      {mark && sign ? (
        <span
          className={`run-mark ${mark.differs ? mark.status : sign.className}${mark.differs ? ` ${DIFFERS[mark.differs].name}` : ""}`}
          data-testid={`run-mark-${props.stage}`}
          data-status={mark.status}
          title={`${mark.differs ? `${DIFFERS[mark.differs].says} · ` : ""}${sign.says}${
            mark.passes > 1 ? `, ${mark.passes} passes` : ""
          }`}
        >
          {mark.differs === "outcome" ? "≠" : sign.glyph}
          {mark.passes > 1 ? ` ${mark.passes}×` : ""}
        </span>
      ) : null}
    </>
  );
}
