import { partOf, type RunSession } from "./session.ts";
import { useRunSession } from "./useRunSession.ts";

/** The run that is going, where the Run panel is not there: which one it is, and a way to stop it. */
export function RunGoing(props: { session: RunSession; onShow: () => void }) {
  const { session } = props;
  const s = useRunSession(session);
  const run = s.runs.find((r) => r.id === s.going);
  if (!run && !s.starting) return null;
  const name = run ? `${run.flowId} ${partOf(run).label}` : null;
  return (
    <span className="run-going" role="status" data-testid="run-going">
      <span className="run-going-name" title={name ? `A run of ${name} is going` : undefined}>
        {name ? `Run of ${name}` : "A run is starting"}
      </span>
      <button type="button" onClick={props.onShow} title="Show it in the Run panel">
        Show
      </button>
      <button
        type="button"
        disabled={run && !session.mayOrder(run).has("abort")}
        onClick={() => session.order("abort")}
        title="Stop the run"
      >
        Stop
      </button>
    </span>
  );
}
