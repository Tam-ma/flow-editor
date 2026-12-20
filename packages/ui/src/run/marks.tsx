import type { StageStatus } from "@flow-editor/runner";
import { createContext, useContext } from "react";

/** What the run shown says about a step of the graph. */
export interface StepMark {
  status: StageStatus;
  /** The passes it made. */
  passes: number;
  /** It ended otherwise than in the run it is compared with. */
  differs: boolean;
}

/** What the graph shows of a run: each step's mark, and where it pauses. */
export interface RunMarks {
  steps: ReadonlyMap<string, StepMark>;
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

export const signOf = (status: StageStatus) => SIGN[status];

/** A step's class for the run shown, and its place in it. */
export const useStepMark = (stage: string): { mark: StepMark | undefined; className: string } => {
  const mark = useContext(RunMarksContext)?.steps.get(stage);
  const className = mark ? `ran-${mark.status}${mark.differs ? " ran-differs" : ""}` : "";
  return { mark, className };
};

/** On a step: where it is in the run, and the breakpoint before it. */
export function StepRunMarks(props: { stage: string }) {
  const marks = useContext(RunMarksContext);
  if (!marks) return null;
  const mark = marks.steps.get(props.stage);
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
      {mark ? (
        <span
          className={`run-mark ${mark.status}${mark.differs ? " differs" : ""}`}
          data-testid={`run-mark-${props.stage}`}
          data-status={mark.status}
          title={`${mark.differs ? "Differs in the comparison · " : ""}${SIGN[mark.status].says}${
            mark.passes > 1 ? `, ${mark.passes} passes` : ""
          }`}
        >
          {mark.differs ? "≠" : SIGN[mark.status].glyph}
          {mark.passes > 1 ? ` ${mark.passes}×` : ""}
        </span>
      ) : null}
    </>
  );
}
