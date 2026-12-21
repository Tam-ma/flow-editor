import {
  type ActionCatalog,
  amountText,
  fieldTitle,
  outcomeWords,
  type SourceId,
  timeIn,
} from "@flow-editor/core";
import {
  clientOf,
  differs,
  isAbsent,
  isOver,
  type LogEntry,
  type OrderName,
  RUN_MODES,
  type RunMode,
  type RunnerStatus,
  type RunState,
  type StageDiff,
  type StageRun,
} from "@flow-editor/runner";
import { Fragment, type ReactNode, useEffect, useId, useState } from "react";
import { tipOf } from "../components/controls.tsx";
import { engineLabel } from "../engines.ts";
import type { Host } from "../host.ts";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";
import { signOf } from "./marks.tsx";
import { StandInsForm } from "./StandIns.tsx";
import {
  comparisonOf,
  hasEnded,
  isSimulated,
  partOf,
  type RunRecord,
  type RunSession,
  recordingOf,
  type ToolsState,
} from "./session.ts";
import { misfit, useRunSession } from "./useRunSession.ts";

const MODES: Record<RunMode, { name: string; says: string }> = {
  "dry-run": {
    name: "Dry run",
    says: "Against a project you choose, with no action done for real: nothing is changed.",
  },
  sandbox: {
    name: "Sandbox",
    says: "In a new, empty folder made for this run. It can never be one of your projects.",
  },
  replay: {
    name: "Replay",
    says: "Plays a recorded run through the flow again, and shows where it ends differently.",
  },
};

const STATUS: Record<RunState["status"], string> = {
  starting: "Starting",
  running: "Running",
  paused: "Paused",
  finished: "Finished",
  aborted: "Aborted",
  refused: "Not run",
  stopped: "Stopped",
  failed: "Failed",
};

/** What the panel needs to know about the flow that is open. */
export interface OpenFlow {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  /** The checkout it was opened from. */
  checkout: string;
  /** The product checkout of its source, whose runner runs it. */
  product: string | undefined;
  flowId: string;
  /** Which flow of the file is open, where a file holds several. */
  part?: string;
  /** The version of its file. */
  version: string;
  /** The versions with a file in the checkout, oldest first. */
  versions: readonly string[];
}

export interface RunPanelProps {
  host: Host;
  session: RunSession;
  source: SourceId;
  flow: OpenFlow | null;
  catalog: ActionCatalog;
  engines: { version: number; note: string }[];
  engine: number;
  onEngine: (v: number) => void;
}

/** The flow that is open, by its runner's name for it. */
export const runsAs = (source: SourceId, flow: Pick<OpenFlow, "flowId" | "part">): string =>
  clientOf(source).flowId(flow.flowId, flow.part);

/** Runs the flow that is open, and shows the runs of this session. */

/** Where a runner says a step's outcome came from, in words; one not known here as it says. */
const FROM_WORDS: Record<string, string> = {
  stub: "stand-in result",
  recorded: "as recorded",
  control: "stopped from here",
  limit: "a limit was reached",
  scripted: "as set for this run",
  children: "from the playbooks it started",
};
const fromWords = (from: string) => FROM_WORDS[from] ?? from;

export function RunPanel(props: RunPanelProps) {
  const { session, source, flow } = props;
  const s = useRunSession(session);
  const run = s.runs.find((r) => r.id === s.shown);
  const status = session.statusOf(source);
  return (
    <section className="run-panel" aria-label="Run" data-testid="run-panel">
      {status ? (
        <RunnerNote
          status={status}
          onLook={() => void session.look(source)}
          onPick={(from) => void session.pickRunner(source, from)}
          onGet={() => void session.getRunnerAgain(source)}
          getting={s.gettingRunner}
          failed={s.runnerFailed}
          run={run}
        />
      ) : (
        <p className="run-note muted">Looking for the runner…</p>
      )}
      {s.error ? (
        <div className="error-bar" role="alert" data-testid="run-error">
          {s.error}
          <button
            type="button"
            className="link"
            onClick={() => session.clearError()}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      ) : null}
      {s.tools && !run ? <Tools tools={s.tools} onAgain={() => session.toolsAgain()} /> : null}
      {run ? (
        <RunView key={run.id} run={run} session={session} source={source} flow={flow} />
      ) : (
        <div className="run-scroll">
          {status?.state !== "ready" ? null : flow ? (
            <RunForm key={runsAs(source, flow)} {...props} flow={flow} status={status} />
          ) : (
            <p className="run-note muted">Open a flow to run it.</p>
          )}
          <History runs={s.runs} going={s.going} onShow={(id) => session.show(id)} />
        </div>
      )}
    </section>
  );
}

/** A size, as a person reads it: 4.8 MB, 80 MB. */
export function megabytes(bytes: number): string {
  const mb = bytes / 1_000_000;
  return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`;
}

/** What an older release of the runner gets before its first run: how much and how far, or why it
 * could not, with npm's own words only under Details. */
function Tools(props: { tools: ToolsState; onAgain: () => void }) {
  const { tools } = props;
  const what = `Getting Lite's runner tools (once, about ${megabytes(tools.bytes)})`;
  if (tools.state === "failed")
    return (
      <div className="no-runner" role="alert" data-testid="lite-tools-failed">
        <strong>Not run</strong>
        <p>Lite's runner tools could not be downloaded.</p>
        <details className="need-details">
          <summary>Details</summary>
          <pre className="mono">{tools.details}</pre>
        </details>
        <div className="run-go">
          <button type="button" onClick={props.onAgain} data-testid="tools-again">
            Try again
          </button>
        </div>
      </div>
    );
  // What is unpacked is measured against about how much it was said to be.
  return <Getting what={what} done={tools.done} total={tools.total} about testId="lite-tools" />;
}

/**
 * Something being downloaded, and how far it has come. Never all of it before it is checked:
 * 99% at most; and past what was expected, how far is not known, and not made up.
 */
function Getting(props: {
  what: string;
  done: number;
  total: number;
  about?: boolean;
  testId: string;
}) {
  const { what, done, total } = props;
  const known = total > 0 && done < total;
  const percent = known ? Math.min(99, Math.round((done / total) * 100)) : null;
  return (
    <div className="lite-tools" role="status" data-testid={props.testId}>
      <p>{what}</p>
      <div className="lite-tools-bar">
        {known ? (
          <progress value={done} max={total} aria-label={what} />
        ) : (
          <progress aria-label={what} />
        )}
        {percent === null ? null : (
          <span className="muted">
            {props.about ? "about " : ""}
            {percent}%
          </span>
        )}
      </div>
    </div>
  );
}

/** Whether there is a runner; and that what it does is made up, for as long as it is. */
function RunnerNote(props: {
  status: RunnerStatus;
  run: RunRecord | undefined;
  onLook: () => void;
  onPick: (from: "dialog" | "checkout") => void;
  onGet: () => void;
  getting: { size: number; done: number } | null;
  failed: string | null;
}) {
  const { status, run, onPick } = props;
  const simulated = run ? isSimulated(run) : status.state === "ready" && status.simulated;
  if (simulated) {
    return (
      <div className="simulated" role="note" data-testid="simulated">
        <strong>Simulated</strong>
        <span>
          {run ? "No step really ran." : "No step really runs."} The outcomes and outputs are made
          up, until this source has a runner.
        </span>
      </div>
    );
  }
  if (status.state === "ready" || run) return null;
  // A release is none to build, install or put another in place of: it can only be got, or tried
  // again.
  const own = status.state === "missing" && status.from === "release";
  const get = status.state === "missing" ? status.get : undefined;
  const failed = get ? props.failed : null;
  // Downloading the release the flows name is routine: it is only said, with how far it has come.
  if (get && props.getting) {
    const { size, done } = props.getting;
    const what = `Getting this version's runner, once, ${megabytes(size)}`;
    return <Getting what={what} done={done} total={size} testId="runner-getting" />;
  }
  // Only of a source whose runner the editor knows: another program would be no use to it.
  const mayPick =
    status.state === "missing" &&
    !own &&
    (status.issue ?? status.picked ?? status.needs) !== undefined;
  return (
    <div className="no-runner" role="note" data-testid="no-runner">
      <strong>{status.state === "missing" ? "No runner" : "Not on this computer"}</strong>
      <p>{failed ? "This version's runner could not be downloaded." : status.why}</p>
      {failed ? (
        <details className="need-details">
          <summary>Details</summary>
          <p className="mono">{failed}</p>
        </details>
      ) : status.state === "missing" && status.details ? (
        <details className="need-details">
          <summary>Details</summary>
          <p className="mono">{status.details}</p>
        </details>
      ) : null}
      {status.state === "missing" && status.needs?.length ? (
        <ul className="runner-needs">
          {status.needs.map((n) => (
            <li key={n.what} data-testid="runner-need">
              {n.what}
              {n.details ? (
                <details className="need-details">
                  <summary>Details</summary>
                  <p className="mono">{n.details}</p>
                </details>
              ) : null}
              {n.commands?.length ? (
                <>
                  {" "}
                  {n.dir ? (
                    <>
                      Build it in <span className="mono">{n.dir}</span>:
                    </>
                  ) : (
                    "To get it:"
                  )}
                  <pre className="mono">{n.commands.join("\n")}</pre>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {status.state === "missing" && status.issue ? (
        <p>
          It is being built in <span className="mono">{status.issue}</span>.
        </p>
      ) : null}
      <div className="run-go">
        {get ? (
          // Whenever it is not being downloaded: there is always a way on.
          <button type="button" onClick={props.onGet} data-testid="get-again">
            Try again
          </button>
        ) : (
          <button type="button" onClick={props.onLook} data-testid="look-again">
            {own ? "Try again" : "Look again"}
          </button>
        )}
        {mayPick ? (
          <button type="button" onClick={() => onPick("dialog")} data-testid="pick-runner">
            Choose the program…
          </button>
        ) : null}
        {status.state === "missing" && status.picked !== undefined ? (
          <button type="button" onClick={() => onPick("checkout")} data-testid="forget-runner">
            {status.instead === "release" ? "Use its release" : "Use the folder's"}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** The open flow's text, unsaved changes and all; a file's version is named by its number. */
const AS_OPEN = "open";
const NO_OTHER = "";

function RunForm(
  props: RunPanelProps & { flow: OpenFlow; status: Extract<RunnerStatus, { state: "ready" }> },
) {
  const { host, session, source, flow, status } = props;
  const { supports } = status;
  const flowId = runsAs(source, flow);
  const s = useRunSession(session);
  const editor = useEditorState(flow.store);
  const base = useId();
  const { version: first, against: second } = s.form;
  const modes = RUN_MODES.filter((m) => supports.modes[m]);
  const mode = modes.find((m) => m === s.form.mode) ?? modes[0] ?? "dry-run";
  const takes = supports.modes[mode];

  const steps = editor.graph?.nodes.map((n) => n.id) ?? [];
  const breakpoints = [...session.breakpointsOf(flowId)].filter((b) => steps.includes(b));
  const errors = editor.issues.filter((i) => i.severity === "error").length;
  const changed = editor.dirty || editor.isNew;
  const openLabel = `${editor.graph?.version ?? flow.version}${changed ? ", with unsaved changes" : ""}`;

  const recording = recordingOf(s, source);
  const recorded = recording?.state;
  const pinned = recorded?.flowVersion;
  const versions = [
    ...(changed || !flow.versions.length ? [{ value: AS_OPEN, label: openLabel }] : []),
    ...flow.versions.map((v) => ({ value: v, label: v === pinned ? `${v}, as recorded` : v })),
  ];
  const known = (v: string | null) => versions.some((x) => x.value === v);
  // A replay is of the version the run was recorded with, until another is chosen.
  const version = known(first)
    ? (first as string)
    : pinned !== undefined && known(pinned)
      ? pinned
      : changed
        ? AS_OPEN
        : flow.version;
  const other = second !== null && known(second) && second !== version ? second : NO_OTHER;

  const why = editor.stale
    ? "The JSON does not parse: fix it first."
    : takes?.script
      ? "This runner has to be told what starts the flow, which the editor cannot do yet."
      : takes?.project && !s.project
        ? "Choose the project to run against."
        : mode === "replay" && !recording
          ? "Choose the recorded run to replay."
          : mode === "replay" && !recorded?.stages.length
            ? "That file has no recorded run in it."
            : mode === "replay" && recorded?.flowId !== undefined && recorded.flowId !== flowId
              ? `That is a run of ${recorded.flowId}: open that flow to replay it.`
              : takes?.standIns
                ? session.standInsProblem(flowId, source)
                : null;

  const start = (step: boolean) => {
    const open = flow.store.fileText();
    const of = (v: string) =>
      v === AS_OPEN
        ? { label: openLabel, definition: open }
        : { label: v, definition: () => host.readFlow(source, flow.flowId, v) };
    void session.start({
      source,
      checkout: flow.checkout,
      product: flow.product,
      mode,
      flowId,
      ...(flow.part === undefined ? {} : { workflow: flow.part }),
      ...(supports.engine ? { engine: props.engine } : {}),
      step,
      stages: steps,
      versions: mode === "replay" ? [version, ...(other ? [other] : [])].map(of) : [of(AS_OPEN)],
    });
  };
  const busy = !!why || s.starting || s.going !== null || s.readingRecording !== null;

  const left = steps.filter((id) => !breakpoints.includes(id));
  return (
    <div className="run-form">
      {status.program ? (
        <div className="run-row">
          <span className="run-label">Runner</span>
          <span
            className={status.program.from === "release" ? "run-path" : "run-path mono"}
            title={[
              status.program.path,
              status.program.version,
              ...(status.program.uses ?? []).map((u) => `${u.name}: ${u.path}`),
            ]
              .filter(Boolean)
              .join("\n")}
            data-testid="run-program"
          >
            {status.program.from === "release" ? (
              "From its release"
            ) : (
              <bdi>{status.program.path}</bdi>
            )}
          </span>
          <span className="run-change">
            {status.program.from === "picked" ? (
              <button
                type="button"
                onClick={() => void session.pickRunner(source, "checkout")}
                title="Stop using the program you chose"
                data-testid="forget-runner"
              >
                Reset
              </button>
            ) : null}
            {/* The release the flows name is the only runner: no other program is chosen. */}
            {status.program.from === "release" ? null : (
              <button
                type="button"
                onClick={() => void session.pickRunner(source)}
                data-testid="pick-runner"
              >
                Change…
              </button>
            )}
          </span>
        </div>
      ) : null}
      <Choice
        label="Kind of run"
        of={modes.map((m) => ({ value: m, name: MODES[m].name, testId: `mode-${m}` }))}
        value={mode}
        onChange={(m) => session.setForm({ mode: m })}
      />
      <p className="muted small">{clientOf(source).says?.[mode] ?? MODES[mode].says}</p>

      {takes?.project ? (
        <PickRow
          label="Project"
          value={s.project?.path}
          none="None chosen"
          onPick={() => void session.pickProject()}
          testId="pick-project"
        />
      ) : null}
      {mode === "replay" ? (
        <>
          <PickRow
            label="Recorded run"
            value={s.readingRecording === null ? recording?.path : undefined}
            none={
              s.readingRecording === null
                ? "None chosen"
                : `Reading… ${Math.floor(s.readingRecording * 100)}%`
            }
            onPick={() => void session.pickRecording(source)}
            testId="pick-recording"
          />
          {recorded?.stages.length ? (
            <p className="muted small" data-testid="recording-about">
              {recorded.simulated ? <span className="tag simulated-tag">simulated</span> : null}{" "}
              {recorded.flowId} {pinned ?? ""}, {count(recorded.stages.length, "step")}
              {recorded.outcome ? `, ended ${recorded.outcome}` : ""}
              {isOver(recorded) ? "" : ". It stops before the run ended."}
              {recorded.malformed
                ? `. ${count(recorded.malformed, "line")} of it cannot be read.`
                : ""}
              {pinned !== undefined && !flow.versions.includes(pinned)
                ? ` Version ${pinned} is not in this folder.`
                : ""}
            </p>
          ) : null}
          <div className="run-pair">
            <div>
              <label htmlFor={`${base}-a`}>Replay with version</label>
              <select
                id={`${base}-a`}
                value={version}
                onChange={(e) => session.setForm({ version: e.target.value })}
                data-testid="replay-version"
              >
                {versions.map((v) => (
                  <option key={v.value} value={v.value}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${base}-b`}>Compare with</label>
              <select
                id={`${base}-b`}
                value={other}
                onChange={(e) => session.setForm({ against: e.target.value })}
                data-testid="replay-against"
              >
                <option value={NO_OTHER}>the recording</option>
                {versions
                  .filter((v) => v.value !== version)
                  .map((v) => (
                    <option key={v.value} value={v.value}>
                      {v.label}
                    </option>
                  ))}
              </select>
            </div>
          </div>
        </>
      ) : null}

      {supports.engine && props.engines.length ? (
        <div className="run-row">
          <label htmlFor={`${base}-engine`}>Engine</label>
          <select
            id={`${base}-engine`}
            value={props.engine}
            onChange={(e) => props.onEngine(Number(e.target.value))}
            data-testid="run-engine"
          >
            {props.engines.map((e) => (
              <option key={e.version} value={e.version}>
                {engineLabel(e)}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <fieldset className="run-breaks">
        <legend>Pause before</legend>
        {breakpoints.map((b) => (
          <button
            key={b}
            type="button"
            className="chip mono"
            onClick={() => session.toggleBreakpoint(flowId, b)}
            aria-label={`Clear the breakpoint before ${b}`}
          >
            {b} <span aria-hidden>×</span>
          </button>
        ))}
        <select
          aria-label="Add a breakpoint"
          value=""
          disabled={!left.length}
          onChange={(e) => {
            if (e.target.value) session.toggleBreakpoint(flowId, e.target.value);
          }}
          data-testid="add-breakpoint"
        >
          <option value="">{breakpoints.length ? "Add…" : "Add a step…"}</option>
          {left.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </fieldset>

      {takes?.standIns && editor.graph ? (
        <StandInsForm
          session={session}
          source={source}
          flowId={flowId}
          graph={editor.graph}
          catalog={props.catalog}
          supports={takes.standIns}
        />
      ) : null}

      <div className="run-go">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() => start(false)}
          data-testid="run"
        >
          {MODES[mode].name}
          {changed && mode !== "replay" ? " with unsaved changes" : ""}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => start(true)}
          title="Pause before every step"
          data-testid="run-steps"
        >
          Step through
        </button>
        {s.starting ? (
          <button
            type="button"
            className="danger"
            onClick={() => session.order("abort")}
            data-testid="cancel-start"
          >
            Cancel
          </button>
        ) : null}
      </div>
      {s.starting ? (
        <p className="muted small" role="status">
          Starting the run…
        </p>
      ) : s.going !== null ? (
        <p className="muted small">A run is still going.</p>
      ) : why ? (
        <p className="muted small" data-testid="run-why">
          {why}
        </p>
      ) : errors ? (
        <p className="run-warn small">
          The flow has {count(errors, "error")}: the runner may refuse it.
        </p>
      ) : null}
    </div>
  );
}

/** A few buttons of which one is on: what is below them follows it. */
function Choice<T extends string | number>(props: {
  label: string;
  of: readonly { value: T; name: string; testId?: string }[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
}) {
  const { label, of, value, onChange, className = "tabs run-modes" } = props;
  return (
    <fieldset className={className} aria-label={label}>
      {of.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          className={`${className === "run-tabs" ? "" : "tab"}${o.value === value ? " active" : ""}`}
          onClick={() => onChange(o.value)}
          data-testid={o.testId}
        >
          {o.name}
        </button>
      ))}
    </fieldset>
  );
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function PickRow(props: {
  label: string;
  value: string | undefined;
  none: string;
  onPick: () => void;
  testId: string;
}) {
  return (
    <div className="run-row">
      <span className="run-label">{props.label}</span>
      <span className={props.value ? "run-path mono" : "run-path muted"} title={props.value}>
        {props.value ? <bdi>{props.value}</bdi> : props.none}
      </span>
      <button type="button" onClick={props.onPick} data-testid={props.testId}>
        {props.value ? "Change…" : "Choose…"}
      </button>
    </div>
  );
}

const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

type Diff = NonNullable<ReturnType<typeof comparisonOf>>["diff"];

/** Whether nothing is missing of what was compared, so that no difference found means none. */
const isSettled = (d: Diff) => !d.incomplete && !d.unknown;

/** How a run ended, in a word or two. */
function endOf(run: RunRecord): string {
  const state = run.parts.at(-1)?.state;
  if (!state) return "";
  const diff = comparisonOf(run)?.diff;
  if (diff && hasEnded(run) && !diff.cannot) {
    if (diff.differences) return count(diff.differences, "difference");
    return isSettled(diff) ? "no difference" : "incomplete";
  }
  return state.status === "finished" ? (state.outcome ?? "finished") : STATUS[state.status];
}

function History(props: {
  runs: readonly RunRecord[];
  going: number | null;
  onShow: (id: number) => void;
}) {
  return (
    <div className="run-history">
      <h3>Runs of this session</h3>
      {props.runs.length ? (
        <ul>
          {props.runs.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => props.onShow(r.id)} data-testid="run-item">
                <span className={`run-dot ${r.parts.at(-1)?.state.status ?? ""}`} aria-hidden />
                <span className="run-what">
                  <span>
                    {MODES[r.mode].name} · <span className="mono">{r.flowId}</span>
                  </span>
                  <span className="muted small">
                    {time(r.at)} · {r.parts.map((p) => p.label).join(" and ")}
                  </span>
                </span>
                <span className="run-end">
                  {endOf(r)}
                  {isSimulated(r) ? <span className="tag simulated-tag">simulated</span> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">None yet. They are kept until the editor closes.</p>
      )}
    </div>
  );
}

type RunTab = "steps" | "compare" | "events";

/** One run: where it is, the orders it takes, and what it did. */
function RunView(props: {
  run: RunRecord;
  session: RunSession;
  source: SourceId;
  flow: OpenFlow | null;
}) {
  const { run, session, source, flow } = props;
  const s = useRunSession(session);
  const text = useText(flow?.store ?? null);
  const part = partOf(run);
  const { state } = part;
  const comparison = comparisonOf(run);
  // Until its runner is gone, whatever the flow's own end.
  const over = s.going !== run.id;
  const [tabChosen, setTab] = useState<RunTab | null>(null);
  const tab = tabChosen ?? (comparison && over ? "compare" : "steps");
  const open = flow
    ? {
        source,
        checkout: flow.checkout,
        product: flow.product,
        flowId: runsAs(source, flow),
        text: text ?? "",
      }
    : null;
  const why = open ? misfit(run, part, open) : null;
  // Its steps can be found in the open flow, also when that is another version.
  const same = run.source === source && open?.flowId === run.flowId;
  const mine = flow && same && run.checkout === flow.checkout ? flow.store : null;

  // The step it pauses before comes into view in the graph.
  const pausedAt = state.paused?.flowId === run.flowId ? state.paused.stage : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: when it pauses, and only then
  useEffect(() => {
    if (pausedAt && mine && !why) mine.select(pausedAt);
  }, [pausedAt]);

  const has = run.supports.modes[run.mode]?.orders ?? [];
  const may = session.mayOrder(run);
  const tabs: [RunTab, string][] = [
    ["steps", "Steps"],
    ...(comparison ? [["compare", "Comparison"] as [RunTab, string]] : []),
    ["events", `Events ${state.dropped + state.log.length}`],
  ];
  return (
    <>
      <header className="run-head">
        <div className="run-title">
          <button
            type="button"
            className="link"
            onClick={() => session.show(null)}
            data-testid="run-back"
          >
            ‹ {over ? "New run" : "Back"}
          </button>
          <span className={`run-status ${state.status}`} role="status" data-testid="run-status">
            {STATUS[state.status]}
          </span>
        </div>
        <div className="run-about">
          <strong>{MODES[run.mode].name}</strong> <span className="mono">{run.flowId}</span>{" "}
          <span className="muted">
            {part.label}
            {run.engine === undefined ? "" : ` · engine ${run.engine}`}
            {run.standIns ? ` · ${count(run.standIns, "stand-in result")}` : ""}
          </span>
        </div>
        {run.project || run.recording ? (
          <div className="run-path mono small" title={run.project ?? run.recording?.path}>
            <bdi>{run.project ?? run.recording?.path}</bdi>
          </div>
        ) : null}
        {state.status === "finished" && state.outcome ? (
          <div className="run-outcome">
            Ended{" "}
            <span title={tipOf(state.outcome, outcomeWords(state.outcome))}>
              {outcomeWords(state.outcome)}
            </span>
          </div>
        ) : null}
        {state.why ? (
          <p className="run-warn run-why small" data-testid="run-why-ended">
            {state.why}
          </p>
        ) : null}
        {state.status === "starting" && !over && clientOf(run.source).starts ? (
          <p className="muted small" data-testid="run-starts">
            {clientOf(run.source).starts}
          </p>
        ) : null}
        {over || !isOver(state) ? null : <Lingers />}
        {why ? (
          <p className="run-aside small" data-testid="run-misfit">
            The graph shows nothing of this run: {why}.
          </p>
        ) : null}
        {state.unused.length ? (
          <p className="run-warn small" data-testid="run-unused">
            Given, but not used by any step: <span className="mono">{state.unused.join(", ")}</span>
          </p>
        ) : null}
        {over ? null : (
          <div className="run-orders">
            {(
              [
                ["resume", "Resume", "Go on to the next breakpoint"],
                ["step", "Step", "Run this step and pause before the next"],
                ["pause", "Pause", "Pause before the next step"],
                ["abort", "Abort", "Stop the run and everything it started"],
              ] as const
            )
              .filter(([o]) => has.includes(o as OrderName))
              .map(([o, name, says]) => (
                <button
                  key={o}
                  type="button"
                  className={
                    o === "abort" ? "danger" : o === "resume" && may.has(o) ? "primary" : ""
                  }
                  title={says}
                  disabled={!may.has(o)}
                  onClick={() => session.order(o)}
                  data-testid={`order-${o}`}
                >
                  {name}
                </button>
              ))}
          </div>
        )}
        {run.parts.length > 1 ? (
          <Choice
            label="Version"
            of={run.parts.map((p, i) => ({ value: i, name: p.label, testId: `run-part-${i}` }))}
            value={run.parts.indexOf(part)}
            onChange={(i) => session.showPart(run.id, i)}
          />
        ) : null}
      </header>
      <Choice
        label="What to show of the run"
        className="run-tabs"
        of={tabs.map(([value, name]) => ({ value, name, testId: `run-tab-${value}` }))}
        value={tab}
        onChange={setTab}
      />
      <div className="run-scroll" data-testid="run-body">
        {tab === "steps" ? (
          <Steps state={state} flowId={run.flowId} store={mine} />
        ) : tab === "compare" && comparison ? (
          <Comparison {...comparison} over={over} store={mine} flowId={run.flowId} />
        ) : (
          <Events state={state} />
        )}
      </div>
    </>
  );
}

/** The flow has ended and its runner has not, for longer than it takes to end. */
function Lingers() {
  const [long, setLong] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLong(true), 1000);
    return () => clearTimeout(t);
  }, []);
  return long ? (
    <p className="run-warn small" role="status" data-testid="run-lingers">
      The flow has ended, and its runner is still there. Abort stops it.
    </p>
  ) : null;
}

const keyOf = (s: StageRun) => JSON.stringify([s.runId, s.stage, s.occurrence]);

// biome-ignore lint/suspicious/noExplicitAny: any source's document
type AnyStore = EditorStore<any> | null;

/** Each pass of a step, in the order they ran. The one picked shows what went in and out. */
function Steps(props: { state: RunState; flowId: string; store: AnyStore }) {
  const { state, flowId, store } = props;
  const [picked, setPicked] = useState<string | null | undefined>();
  const [drawn, setDrawn] = useState(DRAWN);
  const selected = useSelected(store);
  // A step picked in the graph shows its last pass.
  useEffect(() => {
    if (selected) setPicked(undefined);
  }, [selected]);
  const open =
    picked === undefined
      ? (state.stages.findLast((s) => s.flowId === flowId && s.stage === selected) ??
        (selected === null ? state.stages.at(-1) : undefined))
      : state.stages.find((s) => keyOf(s) === picked);
  if (!state.stages.length) {
    return <p className="run-note muted">{isOver(state) ? "No step ran." : "No step yet."}</p>;
  }
  const from = Math.max(0, state.stages.length - drawn);
  const older = from + state.droppedStages;
  return (
    <>
      {older ? (
        <p className="run-note muted small">
          {count(older, "older step")} not shown.{" "}
          {from ? <More onClick={() => setDrawn(drawn + DRAWN)}>Show more</More> : null}
        </p>
      ) : null}
      <ol className="run-steps">
        {state.stages.slice(from).map((s) => {
          const sign = signOf(s.status, s.outcome);
          const isOpen = s === open;
          return (
            <li key={keyOf(s)} className={isOpen ? "open" : undefined}>
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => {
                  setPicked(isOpen ? null : keyOf(s));
                  if (!isOpen && s.flowId === flowId) store?.select(s.stage);
                }}
                data-testid={`ran-${s.stage}-${s.occurrence}`}
              >
                <span className={`run-sign ${sign.className}`} title={sign.says} aria-hidden>
                  {sign.glyph}
                </span>
                <span className="run-name mono">
                  {s.flowId === flowId ? "" : `${s.flowId} / `}
                  {s.stage}
                </span>
                <span className="muted small">
                  {s.occurrence > 1 ? `pass ${s.occurrence}` : ""}
                  {s.undeclared ? <span className="tag undeclared">not declared</span> : null}
                </span>
                <span className={`run-end ${s.status}`}>
                  {s.outcome ? (
                    <span title={tipOf(s.outcome, outcomeWords(s.outcome))}>
                      {outcomeWords(s.outcome)}
                    </span>
                  ) : (
                    sign.says
                  )}
                  {s.from ? <span className="muted small"> · {fromWords(s.from)}</span> : null}
                </span>
              </button>
              {isOpen ? <StepDetail stage={s} /> : null}
            </li>
          );
        })}
      </ol>
    </>
  );
}

const More = (props: { onClick: () => void; children: ReactNode }) => (
  <button type="button" className="link" onClick={props.onClick}>
    {props.children}
  </button>
);

/** The open flow's text, as it changes. */
function useText(store: AnyStore): string | null {
  const [text, set] = useState(() => store?.getState().text ?? null);
  useEffect(() => {
    if (!store) return;
    const read = () => set(store.getState().text);
    read();
    return store.subscribe(read);
  }, [store]);
  return store ? text : null;
}

/** The step picked in the editor, if a flow is open. */
function useSelected(store: AnyStore): string | null {
  const [selected, set] = useState(() => store?.getState().selected ?? null);
  useEffect(() => {
    if (!store) return;
    const read = () => set(store.getState().selected);
    read();
    return store.subscribe(read);
  }, [store]);
  return store ? selected : null;
}

/** The most of a value that is shown. */
const SHOWN = 20_000;

function Json(props: { value: unknown }) {
  const text = JSON.stringify(props.value, null, 2) ?? "nothing";
  return (
    <pre className="run-json mono">
      {text.length > SHOWN
        ? `${text.slice(0, SHOWN)}\n… ${(text.length - SHOWN).toLocaleString("en-US")} more characters`
        : text}
    </pre>
  );
}

const LINE = 120;

/** A value in a line: a text as it is, a time in its unit, and what holds more as its JSON. */
function lineOf(v: unknown, name?: string): ReactNode {
  if (typeof v === "string") return v === "" ? <span className="muted">empty</span> : v;
  if (typeof v === "number") {
    const unit = name ? timeIn(name) : undefined;
    return unit ? amountText(v, unit) : String(v);
  }
  if (typeof v === "boolean") return String(v);
  if (v === null || v === undefined) return <span className="muted">nothing</span>;
  const text = JSON.stringify(v) ?? "";
  return <code className="mono">{text.length > LINE ? `${text.slice(0, LINE)}…` : text}</code>;
}

/**
 * What a step took or gave: each by its title, with the name the file gives it in a tooltip, and
 * all of it as JSON a click away.
 */
function Values(props: { value: unknown; label: string }) {
  const v = props.value;
  const o =
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  if (!o) return <Json value={v} />;
  const names = Object.keys(o);
  if (!names.length) return <p className="muted small">None</p>;
  return (
    <>
      <dl className="run-values">
        {names.map((name) => (
          <div key={name}>
            <dt title={tipOf(name, fieldTitle(name))}>{fieldTitle(name)}</dt>
            <dd>{lineOf(o[name], name)}</dd>
          </div>
        ))}
      </dl>
      <details className="run-raw">
        <summary>{props.label} as JSON</summary>
        <Json value={o} />
      </details>
    </>
  );
}

function StepDetail(props: { stage: StageRun }) {
  const { stage: s } = props;
  return (
    <div className="run-detail" data-testid="step-detail">
      {s.action ? (
        <div className="muted small">
          runs <span className="mono">{s.action}</span>
        </div>
      ) : null}
      {s.undeclared ? (
        <p className="run-warn small" data-testid="undeclared">
          Result not declared: nothing says what this step reports, so the run only took it as done.
          Give it a stand-in result to try more.
        </p>
      ) : null}
      <h4>Inputs</h4>
      <Values value={s.inputs} label="Inputs" />
      {s.wait ? (
        <>
          <h4>Asked</h4>
          <Json value={s.wait.asked} />
          <h4>Answer</h4>
          <p className="small">
            {s.wait.choice === undefined
              ? "none yet"
              : `${s.wait.choice}${s.wait.answer ? `: ${s.wait.answer}` : ""}${s.wait.from ? ` (${s.wait.from})` : ""}`}
          </p>
        </>
      ) : null}
      {s.status === "finished" ? (
        <>
          <h4>Outputs</h4>
          <Values value={s.outputs} label="Outputs" />
        </>
      ) : null}
    </div>
  );
}

/** An outcome, which may be broken between its words: `needs_approval`. */
const outcome = (of: string | undefined) =>
  of?.split("_").map((word, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: the words never change places
    <Fragment key={i}>
      {i ? (
        <>
          _<wbr />
        </>
      ) : null}
      {word}
    </Fragment>
  ));

/** The two runs side by side, each step with the same pass of it in the other. */
function Comparison(props: {
  a: string;
  b: string;
  diff: Diff;
  over: boolean;
  store: AnyStore;
  flowId: string;
}) {
  const { a, b, diff, over, store, flowId } = props;
  const first = diff.stages.findIndex(differs);
  // The first difference is in sight, however long the run was before it.
  const [from, setFrom] = useState(() => (first >= DRAWN ? first - 10 : 0));
  const [drawn, setDrawn] = useState(DRAWN);
  const until = Math.min(diff.stages.length, from + drawn);
  const verdict = (d: Diff["run"]) =>
    differs(d)
      ? d.kind === "only-a"
        ? `only in ${a}`
        : d.kind === "only-b"
          ? `only in ${b}`
          : "differs"
      : d.kind;
  // What the runner says of a pass that only one of them reached is said already.
  const said = (d: Diff["run"]) => [
    `only in the recorded run: ${d.a}`,
    `only in the replayed run: ${d.b}`,
  ];
  const reported = (d: Diff["run"]) =>
    (isAbsent(d) ? d.reported?.filter((r) => !said(d).includes(r)) : d.reported)?.map((r) => (
      <span key={r} className="muted small">
        {" "}
        · {r}
      </span>
    ));
  const row = (d: StageDiff, i: number) => (
    <tr
      key={i}
      className={`${isAbsent(d) ? "absent" : differs(d) ? "differs" : d.kind}${i === first ? " first" : ""}`}
      data-testid={`diff-${d.stage}-${d.occurrence}`}
      data-kind={d.kind}
    >
      <th scope="row">
        <button
          type="button"
          className="link mono"
          disabled={!store || d.flowId !== flowId}
          onClick={() => store?.select(d.stage)}
        >
          {d.flowId === flowId ? "" : `${d.flowId} / `}
          {d.stage}
        </button>
        {d.occurrence > 1 ? <span className="muted small"> pass {d.occurrence}</span> : null}
        {i === first ? <span className="tag first-tag">first difference</span> : null}
      </th>
      <td>{outcome(d.a) ?? <span className="muted">not reached</span>}</td>
      <td>{outcome(d.b) ?? <span className="muted">not reached</span>}</td>
      <td className="run-verdict">
        {verdict(d)}
        {d.outputsDiffer ? <span className="muted small"> · outputs differ</span> : null}
        {reported(d)}
      </td>
    </tr>
  );
  const parts = [
    diff.changed ? `${count(diff.changed, "step")} ended otherwise` : "",
    diff.absent ? `${count(diff.absent, "step")} only in one of them` : "",
    differs(diff.run) ? "the run ended otherwise" : "",
    diff.unknown ? `${diff.unknown} unknown` : "",
  ].filter(Boolean);
  const settled = isSettled(diff);
  const gaps = ([a, b] as const).flatMap((name, i) =>
    diff.gaps[i === 0 ? "a" : "b"].map((gap) => ({ name, gap })),
  );
  if (over && diff.cannot) {
    const { cannot } = diff;
    return (
      <div className="run-compare">
        <div className="run-sum incomplete" data-testid="diff-summary">
          <p>
            <strong>Cannot be compared</strong>: there is no result to compare
          </p>
          <ul className="small">
            {cannot.a ? (
              <li>
                {a}: {cannot.a}
              </li>
            ) : null}
            {cannot.b ? (
              <li>
                {b}: {cannot.b}
              </li>
            ) : null}
          </ul>
        </div>
      </div>
    );
  }
  return (
    <div className="run-compare">
      <div
        className={`run-sum${!over ? "" : diff.differences ? " differs" : settled ? " none" : " incomplete"}`}
        data-testid="diff-summary"
      >
        <p>
          <strong>
            {!over
              ? "Still running"
              : diff.differences
                ? count(diff.differences, "difference")
                : settled
                  ? "No difference"
                  : "Comparison incomplete"}
          </strong>
          {over && !diff.differences && !settled
            ? ": no difference found in what can be compared"
            : ""}
          {over && parts.length ? <span> · {parts.join(", ")}</span> : null}
        </p>
        {over && gaps.length ? (
          <div className="run-gaps" data-testid="diff-gaps">
            {diff.differences ? <strong>Comparison incomplete</strong> : null}
            <ul className="small">
              {gaps.map(({ name, gap }) => (
                <li key={`${name} ${gap}`}>
                  {name}: {gap}
                </li>
              ))}
            </ul>
          </div>
        ) : over && diff.unknown ? (
          <p className="small">The recording does not settle what is unknown.</p>
        ) : null}
      </div>
      <table>
        <thead>
          <tr>
            <th scope="col">Step</th>
            <th scope="col">{a}</th>
            <th scope="col">{b}</th>
            <th scope="col">
              <span className="sr-only">Comparison</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            className={differs(diff.run) ? "whole differs" : `whole ${diff.run.kind}`}
            data-testid="diff-run"
          >
            <th scope="row">Whole run</th>
            <td>{outcome(diff.run.a) ?? <span className="muted">no end</span>}</td>
            <td>{outcome(diff.run.b) ?? <span className="muted">no end</span>}</td>
            <td className="run-verdict">
              {verdict(diff.run)}
              {reported(diff.run)}
            </td>
          </tr>
          {from ? (
            <tr>
              <td colSpan={4}>
                <More onClick={() => setFrom(0)}>{count(from, "earlier step")}</More>
              </td>
            </tr>
          ) : null}
          {diff.stages.slice(from, until).map((d, i) => row(d, from + i))}
          {until < diff.stages.length ? (
            <tr>
              <td colSpan={4}>
                <More onClick={() => setDrawn(drawn + DRAWN)}>
                  {count(diff.stages.length - until, "later step")}
                </More>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {diff.others.length ? (
        <>
          <h4>The runner also reports</h4>
          <ul className="small">
            {diff.others.slice(0, DRAWN).map((o, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: they have no identity
              <li key={i}>{o}</li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** The most entries, or steps, drawn at once. */
const DRAWN = 500;

/** Everything that happened, newest last: also what the editor does not know. */
function Events(props: { state: RunState }) {
  const { log, dropped } = props.state;
  const shown = log.slice(-DRAWN);
  const older = dropped + log.length - shown.length;
  return (
    <>
      {older ? (
        <p className="run-note muted small">{count(older, "older entry")} not shown.</p>
      ) : null}
      <ol className="run-log" data-testid="run-log">
        {shown.map((l) => (
          <LogRow key={l.n} entry={l} />
        ))}
      </ol>
    </>
  );
}

function LogRow(props: { entry: LogEntry }) {
  const l = props.entry;
  switch (l.kind) {
    case "event": {
      const e = l.event;
      const about = [
        e.stage,
        e.engineEvent,
        e.outcome ?? e.status,
        e.reason,
        typeof e.raw.message === "string" ? e.raw.message : undefined,
      ].filter(Boolean);
      return (
        <li>
          <details>
            <summary>
              <code className="mono">{e.type}</code>{" "}
              <span className="muted">{about.join(" · ")}</span>
              {e.known ? null : <span className="tag new">unknown type</span>}
              {e.type === "stub.undeclared" ? (
                <span className="tag undeclared">result not declared</span>
              ) : null}
            </summary>
            <Json value={e.raw} />
          </details>
        </li>
      );
    }
    case "bad":
      return (
        <li className="bad">
          <details>
            <summary>
              <span className="tag dirty">not an event</span> line {l.line}: {l.reason}
            </summary>
            {l.text ? <pre className="run-json mono">{l.text.slice(0, SHOWN)}</pre> : null}
          </details>
        </li>
      );
    case "sent":
      return (
        <li className="sent">
          sent <span className="mono">{l.line}</span>
        </li>
      );
    case "order":
      return null;
    case "unsent":
      return (
        <li className="bad">
          “{l.order}” did not reach the runner: {l.why}
        </li>
      );
    case "exit":
      return (
        <li className="sent">
          {l.code === null ? "the runner was stopped" : `the runner ended with code ${l.code}`}
        </li>
      );
    default:
      return <li className={l.kind}>{l.text}</li>;
  }
}
