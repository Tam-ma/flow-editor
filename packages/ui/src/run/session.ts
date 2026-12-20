import type { SourceId } from "@flow-editor/core";
import {
  compareRuns,
  controlLine,
  isOver,
  type Order,
  orders,
  type Picked,
  parseLine,
  parseStream,
  type RunDiff,
  type RunEntry,
  type RunMode,
  type RunnerHost,
  type RunnerStatus,
  type RunOutput,
  type RunState,
  readStandIns,
  reduceRun,
  type StandIns,
  type StepStandIns,
  standInsText,
  startRun,
  toRunnerFile,
} from "@flow-editor/runner";
import { failure } from "../host.ts";

/** A recorded run the owner picked, read. */
export interface Recording extends Picked {
  state: RunState;
}

/** One version of the flow that a run ran. */
export interface RunPart {
  /** The version, and what is special about it. */
  label: string;
  state: RunState;
}

/** A run made in this session. A replay against two versions has two parts. */
export interface RunRecord {
  id: number;
  mode: RunMode;
  flowId: string;
  engine?: number;
  /** When it started, in ms. */
  at: number;
  project?: string;
  recording?: Recording;
  /** How many steps had a stand-in result. */
  standIns?: number;
  parts: RunPart[];
}

export interface StartOptions {
  source: SourceId;
  mode: RunMode;
  flowId: string;
  engine?: number;
  /** Pause before every step. */
  step: boolean;
  /** The steps the flow has: a breakpoint on one it no longer has is not sent. */
  stages: readonly string[];
  /** What to run: one version, or two to compare. */
  versions: readonly { label: string; definition: string }[];
}

/** What the form that starts a run was last set to. */
export interface RunForm {
  /** Null for the first kind of run the runner has. */
  mode: RunMode | null;
  /** The version to replay with; null for the one recorded. */
  version: string | null;
  /** The version to compare it with; null for the recording. */
  against: string | null;
}

export interface RunSessionState {
  form: RunForm;
  /** Null until the host has said whether there is a runner. */
  status: RunnerStatus | null;
  project: Picked | null;
  recording: Recording | null;
  /** The steps to pause before, by flow. */
  breakpoints: ReadonlyMap<string, ReadonlySet<string>>;
  /** The stand-in results of the next run, by flow. */
  standIns: ReadonlyMap<string, StandIns>;
  /** The runs of this session, newest first. */
  runs: readonly RunRecord[];
  /** The run that is going. */
  going: number | null;
  /** The run shown; null for the form that starts one. */
  shown: number | null;
  error: string | null;
}

/** The runs kept. */
export const MAX_RUNS = 20;

const NONE: ReadonlySet<string> = new Set();

/**
 * The runs of this session and what the next is made with. It follows one run at a time and
 * sends it only the orders that may be sent then, so a click too many ends no pause by mistake.
 */
export class RunSession {
  private state: RunSessionState = {
    form: { mode: null, version: null, against: null },
    status: null,
    project: null,
    recording: null,
    breakpoints: new Map(),
    standIns: new Map(),
    runs: [],
    going: null,
    shown: null,
    error: null,
  };
  private readonly listeners = new Set<() => void>();
  private looks = 0;
  private count = 0;
  /** A run is being started or followed. */
  private busy = false;
  /** The run going: its id at the host, and its source. */
  private host: { run: number; source: SourceId } | null = null;

  constructor(private readonly runner: RunnerHost) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getState = (): RunSessionState => this.state;

  private set(patch: Partial<RunSessionState>): void {
    this.state = { ...this.state, ...patch };
    for (const l of [...this.listeners]) l();
  }

  /** Asks whether the source has a runner here. */
  async look(source: SourceId): Promise<void> {
    const at = ++this.looks;
    let status: RunnerStatus;
    try {
      status = await this.runner.runnerStatus(source);
    } catch (e) {
      status = { state: "missing", why: `Could not look for the runner: ${failure(e)}` };
    }
    if (at === this.looks) this.set({ status });
  }

  setForm(form: Partial<RunForm>): void {
    this.set({ form: { ...this.state.form, ...form } });
  }

  show(run: number | null): void {
    this.set({ shown: run, error: null });
  }

  /** Says why something about a run could not be done. */
  fail(error: string): void {
    this.set({ error });
  }

  clearError(): void {
    this.set({ error: null });
  }

  async pickProject(): Promise<void> {
    try {
      const project = await this.runner.pickProject();
      if (project) this.set({ project, error: null });
    } catch (e) {
      this.set({ error: `Could not choose a project: ${failure(e)}` });
    }
  }

  async pickRecording(source: SourceId): Promise<void> {
    try {
      const picked = await this.runner.pickRecording();
      if (!picked) return;
      const { id, path, text } = picked;
      const state = reduceRun(startRun(source), parseStream(source, text));
      this.set({ recording: { id, path, state }, error: null });
    } catch (e) {
      this.set({ error: `Could not read the recording: ${failure(e)}` });
    }
  }

  breakpointsOf(flowId: string): ReadonlySet<string> {
    return this.state.breakpoints.get(flowId) ?? NONE;
  }

  /** Sets or clears a breakpoint, also in a run of this flow that is going. */
  toggleBreakpoint(flowId: string, stage: string): void {
    const of = new Set(this.breakpointsOf(flowId));
    if (!of.delete(stage)) of.add(stage);
    this.set({ breakpoints: new Map(this.state.breakpoints).set(flowId, of) });
    const run = this.running();
    if (run?.flowId === flowId) this.send({ type: "breakpoints", stages: [...of] });
  }

  private setStandIns(flowId: string, all: StandIns): void {
    this.set({ standIns: new Map(this.state.standIns).set(flowId, all) });
  }

  /** What a step reports in the next runs; null for its normal result. */
  setStandIn(flowId: string, step: string, to: StepStandIns | null): void {
    const all = new Map(this.state.standIns.get(flowId));
    if (to) all.set(step, to);
    else all.delete(step);
    this.setStandIns(flowId, all);
  }

  async saveStandIns(flowId: string): Promise<void> {
    const text = standInsText(flowId, this.state.standIns.get(flowId) ?? new Map());
    try {
      await this.runner.saveStandIns(`${flowId}-stand-ins.json`, text);
    } catch (e) {
      this.fail(`The stand-in results were not saved: ${failure(e)}`);
    }
  }

  /** Replaces the flow's stand-ins with a saved file's. */
  async loadStandIns(flowId: string): Promise<void> {
    try {
      const file = await this.runner.openStandIns();
      if (!file) return;
      const read = readStandIns(file.text);
      if ("error" in read) throw new Error(read.error);
      if (read.flow !== undefined && read.flow !== flowId) {
        throw new Error(`they are for ${read.flow}`);
      }
      this.setStandIns(flowId, read.standIns);
    } catch (e) {
      this.fail(`The stand-in results were not loaded: ${failure(e)}`);
    }
  }

  private running(): RunRecord | undefined {
    return this.state.runs.find((r) => r.id === this.state.going);
  }

  /** Sends an order to the run that is going, if it may be sent now. */
  order(type: "resume" | "step" | "pause" | "abort"): void {
    this.send({ type });
  }

  private send(order: Order): void {
    const run = this.running();
    const part = run?.parts.at(-1);
    const { status } = this.state;
    if (!run || !part || !this.host || status?.state !== "ready") return;
    if (!orders(part.state, status.supports.orders).has(order.type)) return;
    const { run: id, source } = this.host;
    let line: string;
    try {
      line = controlLine(source, order);
    } catch (e) {
      this.set({ error: failure(e) });
      return;
    }
    // Noted before it is sent: a second click finds the run no longer paused.
    this.add(run.id, [{ kind: "sent", line }]);
    this.runner.sendOrder(id, order).catch((e) => {
      this.add(run.id, [{ kind: "note", text: `"${line}" was not sent: ${failure(e)}` }]);
    });
  }

  /** More happened in the last part of a run. */
  private add(id: number, entries: RunEntry[]): void {
    this.set({
      runs: this.state.runs.map((r) =>
        r.id === id
          ? {
              ...r,
              parts: r.parts.map((p, i) =>
                i === r.parts.length - 1 ? { ...p, state: reduceRun(p.state, entries) } : p,
              ),
            }
          : r,
      ),
    });
  }

  /** Runs the flow, and follows it to its end. Does nothing while a run is going. */
  async start(opts: StartOptions): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.runAll(opts);
    } finally {
      this.busy = false;
      this.host = null;
      this.set({ going: null });
    }
  }

  private async runAll(opts: StartOptions): Promise<void> {
    const { project, recording } = this.state;
    const id = ++this.count;
    const has = new Set(opts.stages);
    this.set({ error: null });
    const { status } = this.state;
    const takes = status?.state === "ready" && status.supports.standIns?.modes.includes(opts.mode);
    const given = takes ? this.state.standIns.get(opts.flowId) : undefined;
    let standIns: string | undefined;
    try {
      if (given?.size) standIns = toRunnerFile(opts.source, opts.flowId, given);
    } catch (e) {
      this.fail(`The run did not start: ${failure(e)}`);
      return;
    }
    for (const [n, version] of opts.versions.entries()) {
      let run: number;
      try {
        run = await this.runner.startRun({
          source: opts.source,
          mode: opts.mode,
          definition: version.definition,
          ...(opts.engine === undefined ? {} : { engine: opts.engine }),
          breakpoints: [...this.breakpointsOf(opts.flowId)].filter((s) => has.has(s)),
          step: opts.step,
          ...(opts.mode === "dry-run" && project ? { project: project.id } : {}),
          ...(opts.mode === "replay" && recording ? { recording: recording.id } : {}),
          ...(standIns === undefined ? {} : { standIns }),
        });
      } catch (e) {
        this.set({ error: `The run did not start: ${failure(e)}` });
        return;
      }
      this.host = { run, source: opts.source };
      const part: RunPart = { label: version.label, state: startRun(opts.source) };
      if (n === 0) {
        const record: RunRecord = {
          id,
          mode: opts.mode,
          flowId: opts.flowId,
          at: Date.now(),
          parts: [part],
          ...(opts.engine === undefined ? {} : { engine: opts.engine }),
          ...(opts.mode === "dry-run" && project ? { project: project.path } : {}),
          ...(opts.mode === "replay" && recording ? { recording } : {}),
          ...(given?.size ? { standIns: given.size } : {}),
        };
        this.set({
          runs: [record, ...this.state.runs].slice(0, MAX_RUNS),
          going: id,
          shown: id,
        });
      } else {
        this.set({
          runs: this.state.runs.map((r) => (r.id === id ? { ...r, parts: [...r.parts, part] } : r)),
        });
      }
      await this.follow(id, run, opts.source);
      const ended = this.state.runs.find((r) => r.id === id)?.parts.at(-1)?.state;
      if (ended?.status === "aborted") return;
    }
  }

  /** Reads what the run writes until it ends. */
  private async follow(id: number, run: number, source: SourceId): Promise<void> {
    let line = 0;
    for (;;) {
      let out: RunOutput[];
      try {
        out = await this.runner.readRun(run);
      } catch (e) {
        this.add(id, [
          { kind: "note", text: `the run can no longer be followed: ${failure(e)}` },
          { kind: "exit", code: null },
        ]);
        return;
      }
      const entries = out.map((o): RunEntry => {
        if (o.kind === "line") return parseLine(source, o.text, ++line);
        if (o.kind !== "cut") return o;
        const size = o.bytes.toLocaleString("en-US");
        return {
          kind: "bad",
          line: ++line,
          text: "",
          reason: `a line of ${size} bytes is too long to be read`,
        };
      });
      if (entries.length) this.add(id, entries);
      if (out.at(-1)?.kind === "exit") return;
    }
  }
}

/** A replay's comparison: with its recording, or one version with the other. */
export function comparisonOf(run: RunRecord): { a: string; b: string; diff: RunDiff } | null {
  const [first, second] = run.parts;
  if (!first || run.mode !== "replay") return null;
  if (second) {
    return { a: first.label, b: second.label, diff: compareRuns(first.state, second.state) };
  }
  if (!run.recording) return null;
  return {
    a: "Recorded",
    b: first.label,
    diff: compareRuns(run.recording.state, first.state, { recording: true }),
  };
}

/** Whether any of it was acted out. */
export const isSimulated = (run: RunRecord): boolean =>
  run.parts.some((p) => p.state.simulated) || !!run.recording?.state.simulated;

/** Whether every part has ended. */
export const hasEnded = (run: RunRecord): boolean => run.parts.every((p) => isOver(p.state));
