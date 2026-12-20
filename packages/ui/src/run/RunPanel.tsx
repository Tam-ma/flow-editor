import type { ActionCatalog, SourceId } from "@flow-editor/core";
import {
  type DiffKind,
  isOver,
  type LogEntry,
  orders,
  type RunMode,
  type RunnerStatus,
  type RunState,
  type StageDiff,
  type StageRun,
} from "@flow-editor/runner";
import { useEffect, useId, useState } from "react";
import { failure, type Host } from "../host.ts";
import type { EditorStore } from "../store.ts";
import { useEditorState } from "../useStore.ts";
import { signOf } from "./marks.tsx";
import { StandInsForm } from "./StandIns.tsx";
import { comparisonOf, isSimulated, type RunRecord, type RunSession } from "./session.ts";
import { useRunSession } from "./useRunSession.ts";

const MODES: Record<RunMode, { name: string; says: string }> = {
  "dry-run": {
    name: "Dry run",
    says: "Against a project you choose, with every action stubbed: nothing is changed.",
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
  failed: "Failed",
};

/** What the panel needs to know about the flow that is open. */
export interface OpenFlow {
  // biome-ignore lint/suspicious/noExplicitAny: any source's document
  store: EditorStore<any>;
  flowId: string;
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

/** Runs the flow that is open, and shows the runs of this session. */
export function RunPanel(props: RunPanelProps) {
  const { session, source, flow } = props;
  const s = useRunSession(session);
  const run = s.runs.find((r) => r.id === s.shown);
  return (
    <section className="run-panel" aria-label="Run" data-testid="run-panel">
      {s.status ? (
        <RunnerNote status={s.status} onLook={() => void session.look(source)} run={run} />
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
      {run ? (
        <RunView key={run.id} run={run} session={session} flow={flow} status={s.status} />
      ) : (
        <div className="run-scroll">
          {s.status?.state !== "ready" ? null : flow ? (
            <RunForm key={flow.flowId} {...props} flow={flow} status={s.status} />
          ) : (
            <p className="run-note muted">Open a flow to run it.</p>
          )}
          <History runs={s.runs} going={s.going} onShow={(id) => session.show(id)} />
        </div>
      )}
    </section>
  );
}

/** Whether there is a runner; and that what it does is made up, for as long as it is. */
function RunnerNote(props: {
  status: RunnerStatus;
  run: RunRecord | undefined;
  onLook: () => void;
}) {
  const { status, run } = props;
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
  if (status.state === "ready") return null;
  return (
    <div className="no-runner" role="note" data-testid="no-runner">
      <strong>{status.state === "missing" ? "No runner" : "Not on this computer"}</strong>
      <p>{status.why}</p>
      {status.state === "missing" && status.issue ? (
        <p>
          It is being built in <span className="mono">{status.issue}</span>.
        </p>
      ) : null}
      <button type="button" onClick={props.onLook}>
        Look again
      </button>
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
  const s = useRunSession(session);
  const editor = useEditorState(flow.store);
  const base = useId();
  const { version: first, against: second } = s.form;
  const mode =
    s.form.mode && supports.modes.includes(s.form.mode)
      ? s.form.mode
      : (supports.modes[0] ?? "dry-run");
  const [reading, setReading] = useState(false);

  const steps = editor.graph?.nodes.map((n) => n.id) ?? [];
  const breakpoints = [...session.breakpointsOf(flow.flowId)].filter((b) => steps.includes(b));
  const errors = editor.issues.filter((i) => i.severity === "error").length;
  const changed = editor.dirty || editor.isNew;
  const openLabel = `${editor.graph?.version ?? flow.version}${changed ? ", with unsaved changes" : ""}`;

  const recorded = s.recording?.state;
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
    : mode === "dry-run" && supports.project && !s.project
      ? "Choose the project to run against."
      : mode === "replay" && !s.recording
        ? "Choose the recorded run to replay."
        : mode === "replay" && !recorded?.stages.length
          ? "That file has no recorded run in it."
          : mode === "replay" && recorded?.flowId !== undefined && recorded.flowId !== flow.flowId
            ? `That is a run of ${recorded.flowId}: open that flow to replay it.`
            : null;

  const start = async (step: boolean) => {
    const read = async (v: string) =>
      v === AS_OPEN
        ? { label: openLabel, definition: flow.store.fileText() }
        : { label: v, definition: await host.readFlow(source, flow.flowId, v) };
    setReading(true);
    let what: { label: string; definition: string }[];
    try {
      what =
        mode === "replay"
          ? await Promise.all([version, ...(other === NO_OTHER ? [] : [other])].map(read))
          : [{ label: openLabel, definition: flow.store.fileText() }];
    } catch (e) {
      session.fail(`The run did not start: ${failure(e)}`);
      return;
    } finally {
      setReading(false);
    }
    await session.start({
      source,
      mode,
      flowId: flow.flowId,
      ...(supports.engine ? { engine: props.engine } : {}),
      step,
      stages: steps,
      versions: what,
    });
  };

  const left = steps.filter((id) => !breakpoints.includes(id));
  return (
    <div className="run-form">
      <div className="tabs run-modes" role="tablist" aria-label="Kind of run">
        {supports.modes.map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={m === mode}
            className={m === mode ? "tab active" : "tab"}
            onClick={() => session.setForm({ mode: m })}
            data-testid={`mode-${m}`}
          >
            {MODES[m].name}
          </button>
        ))}
      </div>
      <p className="muted small">{MODES[mode].says}</p>

      {mode === "dry-run" && supports.project ? (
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
            value={s.recording?.path}
            none="None chosen"
            onPick={() => void session.pickRecording(source)}
            testId="pick-recording"
          />
          {recorded?.stages.length ? (
            <p className="muted small" data-testid="recording-about">
              {recorded.simulated ? <span className="tag simulated-tag">simulated</span> : null}{" "}
              {recorded.flowId} {pinned ?? ""}, {count(recorded.stages.length, "step")}
              {recorded.outcome ? `, ended ${recorded.outcome}` : ""}
              {isOver(recorded) ? "" : ". It stops before the run ended."}
              {pinned !== undefined && !flow.versions.includes(pinned)
                ? ` Version ${pinned} is not in this checkout.`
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
                {e.version} · {e.note}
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
            onClick={() => session.toggleBreakpoint(flow.flowId, b)}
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
            if (e.target.value) session.toggleBreakpoint(flow.flowId, e.target.value);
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

      {supports.standIns?.modes.includes(mode) && editor.graph ? (
        <StandInsForm
          session={session}
          flowId={flow.flowId}
          graph={editor.graph}
          catalog={props.catalog}
          supports={supports.standIns}
        />
      ) : null}

      <div className="run-go">
        <button
          type="button"
          className="primary"
          disabled={!!why || reading || s.going !== null}
          onClick={() => void start(false)}
          data-testid="run"
        >
          {MODES[mode].name}
          {changed && mode !== "replay" ? " with unsaved changes" : ""}
        </button>
        <button
          type="button"
          disabled={!!why || reading || s.going !== null}
          onClick={() => void start(true)}
          title="Pause before every step"
          data-testid="run-steps"
        >
          Step through
        </button>
      </div>
      {s.going !== null ? (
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

/** How a run ended, in a word or two. */
function endOf(run: RunRecord): string {
  const state = run.parts.at(-1)?.state;
  if (!state) return "";
  const diff = comparisonOf(run)?.diff;
  if (diff && isOver(state) && state.status !== "refused") {
    return diff.differences ? count(diff.differences, "difference") : "no difference";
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
  flow: OpenFlow | null;
  status: RunnerStatus | null;
}) {
  const { run, session, flow, status } = props;
  const [partChosen, setPart] = useState<number | null>(null);
  const n = partChosen ?? run.parts.length - 1;
  const part = run.parts[n] ?? run.parts[0]!;
  const { state } = part;
  const comparison = comparisonOf(run);
  const over = run.parts.every((p) => isOver(p.state));
  const [tabChosen, setTab] = useState<RunTab | null>(null);
  const tab = tabChosen ?? (comparison && over ? "compare" : "steps");
  const mine = flow?.flowId === run.flowId ? flow.store : null;

  // The step it pauses before comes into view in the graph.
  const pausedAt = state.paused?.flowId === run.flowId ? state.paused.stage : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: when it pauses, and only then
  useEffect(() => {
    if (pausedAt && mine) mine.select(pausedAt);
  }, [pausedAt]);

  const supports = status?.state === "ready" ? status.supports.orders : [];
  const may = orders(run.parts.at(-1)!.state, supports);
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
            Ended <span className="mono">{state.outcome}</span>
          </div>
        ) : null}
        {state.why ? (
          <p className="run-warn small" data-testid="run-why-ended">
            {state.why}
          </p>
        ) : null}
        {state.unused.length ? (
          <p className="run-warn small" data-testid="run-unused">
            No step asked for the stand-in {state.unused.length === 1 ? "result" : "results"} for{" "}
            <span className="mono">{state.unused.join(", ")}</span>.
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
              .filter(([o]) => supports.includes(o))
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
          <div className="tabs run-modes" role="tablist" aria-label="Version">
            {run.parts.map((p, i) => (
              <button
                // biome-ignore lint/suspicious/noArrayIndexKey: the parts keep their places
                key={i}
                type="button"
                role="tab"
                aria-selected={i === n}
                className={i === n ? "tab active" : "tab"}
                onClick={() => setPart(i)}
              >
                {p.label}
              </button>
            ))}
          </div>
        ) : null}
      </header>
      <div className="run-tabs" role="tablist" aria-label="What to show of the run">
        {tabs.map(([t, name]) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={t === tab}
            className={t === tab ? "active" : ""}
            onClick={() => setTab(t)}
            data-testid={`run-tab-${t}`}
          >
            {name}
          </button>
        ))}
      </div>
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

const keyOf = (s: StageRun) => JSON.stringify([s.runId, s.stage, s.occurrence]);

// biome-ignore lint/suspicious/noExplicitAny: any source's document
type AnyStore = EditorStore<any> | null;

/** Each pass of a step, in the order they ran. The one picked shows what went in and out. */
function Steps(props: { state: RunState; flowId: string; store: AnyStore }) {
  const { state, flowId, store } = props;
  const [picked, setPicked] = useState<string | null | undefined>();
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
  return (
    <ol className="run-steps">
      {state.stages.map((s) => {
        const sign = signOf(s.status);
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
              <span className={`run-sign ${s.status}`} title={sign.says} aria-hidden>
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
                {s.outcome ?? sign.says}
                {s.from ? <span className="muted small"> · {s.from}</span> : null}
              </span>
            </button>
            {isOpen ? <StepDetail stage={s} /> : null}
          </li>
        );
      })}
    </ol>
  );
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
      <Json value={s.inputs} />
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
          <Json value={s.outputs} />
        </>
      ) : null}
    </div>
  );
}

const DIFF: Record<DiffKind, string> = {
  same: "same",
  outcome: "differs",
  "only-a": "differs",
  "only-b": "differs",
  unknown: "unknown",
};

/** The two runs side by side, each step with the same pass of it in the other. */
function Comparison(props: {
  a: string;
  b: string;
  diff: NonNullable<ReturnType<typeof comparisonOf>>["diff"];
  over: boolean;
  store: AnyStore;
  flowId: string;
}) {
  const { a, b, diff, over, store, flowId } = props;
  const row = (d: StageDiff, i: number) => {
    const differs = d.kind !== "unknown" && (d.kind !== "same" || !!d.reported?.length);
    return (
      <tr
        key={i}
        className={differs ? "differs" : d.kind}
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
        </th>
        <td>{d.a ?? <span className="muted">not reached</span>}</td>
        <td>{d.b ?? <span className="muted">not reached</span>}</td>
        <td className="run-verdict">
          {differs ? "differs" : DIFF[d.kind]}
          {d.outputsDiffer ? <span className="muted small"> · outputs differ</span> : null}
          {d.reported?.map((r) => (
            <span key={r} className="muted small">
              {" "}
              · {r}
            </span>
          ))}
        </td>
      </tr>
    );
  };
  const first = diff.stages.find(
    (d) => d.kind !== "unknown" && (d.kind !== "same" || !!d.reported?.length),
  );
  const runDiffers =
    diff.run.kind !== "unknown" && (diff.run.kind !== "same" || !!diff.run.reported?.length);
  return (
    <div className="run-compare">
      <p className={diff.differences ? "run-sum differs" : "run-sum"} data-testid="diff-summary">
        <strong>
          {!over
            ? "Still running"
            : diff.differences
              ? count(diff.differences, "difference")
              : "No difference"}
        </strong>
        {over && first ? (
          <span>
            {" "}
            · the first at <span className="mono">{first.stage}</span>
          </span>
        ) : null}
        {diff.unknown ? (
          <span>
            {" "}
            · {diff.unknown} unknown
            {diff.incomplete
              ? ": the recording stops before its run ended"
              : ": the recording does not settle them"}
          </span>
        ) : null}
      </p>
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
          {diff.stages.map(row)}
          <tr
            className={runDiffers ? "whole differs" : `whole ${diff.run.kind}`}
            data-testid="diff-run"
          >
            <th scope="row">Whole run</th>
            <td>{diff.run.a}</td>
            <td>{diff.run.b}</td>
            <td className="run-verdict">{runDiffers ? "differs" : DIFF[diff.run.kind]}</td>
          </tr>
        </tbody>
      </table>
      {diff.others.length ? (
        <>
          <h4>The runner also reports</h4>
          <ul className="small">
            {diff.others.map((o, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: they have no identity
              <li key={i}>{o}</li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** The most entries drawn; the rest are older. */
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
              <span className="mono">{e.type}</span>{" "}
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
