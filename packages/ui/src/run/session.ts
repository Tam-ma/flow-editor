import type { SourceId } from "@flow-editor/core";
import {
  compareRuns,
  hasExited,
  type ModeSupports,
  type Order,
  type OrderName,
  orders,
  type Picked,
  parseLine,
  type RunDiff,
  type RunEntry,
  type RunMode,
  type RunnerGet,
  type RunnerHost,
  type RunnerStatus,
  type RunnerSupports,
  type RunOutput,
  type RunRequest,
  type RunState,
  readRecording,
  readStandIns,
  reduceRun,
  type StandIns,
  type Started,
  type StepStandIns,
  standInsText,
  startRun,
  toRunnerFile,
} from "@flow-editor/runner";
import { failure, HostError } from "../host.ts";

/** A recorded run the owner picked, read. */
export interface Recording extends Picked {
  state: RunState;
}

/** One version of the flow that a run ran. */
export interface RunPart {
  /** The version, and what is special about it. */
  label: string;
  /** The text that ran: what it did is true of this text only. */
  definition: string;
  state: RunState;
}

/** A run made in this session. A replay against two versions has two parts. */
export interface RunRecord {
  id: number;
  source: SourceId;
  /** The checkout the flow was opened from. */
  checkout: string;
  /** The product checkout its program is the runner of. */
  product: string | undefined;
  mode: RunMode;
  /** The runner's id of the flow. */
  flowId: string;
  /** It was only acted out: known from its start, whatever its runner writes. */
  simulated: boolean;
  /** What its runner can do, however the runner's status changes later. */
  supports: RunnerSupports;
  engine?: number;
  /** When it started, in ms. */
  at: number;
  project?: string;
  recording?: Recording;
  /** How many steps had a stand-in result. */
  standIns?: number;
  parts: RunPart[];
  /** Both parts are one run of a runner that takes two versions. */
  together: boolean;
  /** The part shown; null for the newest. */
  part: number | null;
}

export interface StartOptions {
  source: SourceId;
  checkout: string;
  product: string | undefined;
  mode: RunMode;
  /** The runner's id of the flow. */
  flowId: string;
  /** Which flow of the file it is, where a file holds several. */
  workflow?: string;
  engine?: number;
  /** Pause before every step. */
  step: boolean;
  /** The steps the flow has: a breakpoint on one it no longer has is not sent. */
  stages: readonly string[];
  /** What to run: one version, or two to compare. */
  versions: readonly { label: string; definition: string | (() => Promise<string>) }[];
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

/** Outputs being written that are not a JSON object yet. */
export interface Draft {
  step: string;
  /** Which of the step's, from 0. */
  visit: number;
  text: string;
}

export interface RunSessionState {
  form: RunForm;
  /** Null until the host has said whether there is a runner, of the source asked about last. */
  status: RunnerStatus | null;
  /** What was asked about last: a source, and the product checkout its runner is in. */
  about: { source: SourceId; product: string | undefined } | null;
  project: Picked | null;
  recording: Recording | null;
  /** How much of a recording has been read, from 0 to 1; null when none is being read. */
  readingRecording: number | null;
  /** The steps to pause before, by flow. */
  breakpoints: ReadonlyMap<string, ReadonlySet<string>>;
  /** The stand-in results of the next run, by flow. */
  standIns: ReadonlyMap<string, StandIns>;
  /** By flow, what cannot be read of them: a run or a file would have what was there before. */
  drafts: ReadonlyMap<string, readonly Draft[]>;
  /** The runs of this session, newest first. */
  runs: readonly RunRecord[];
  /** A run is being started, and nothing of it is there to show yet. */
  starting: boolean;
  /** The run that is going: until its runner has ended, not only the flow. */
  going: number | null;
  /** A pause was just ended or is just beginning: the next click may be meant for the last. */
  held: boolean;
  /** The run shown; null for the form that starts one. */
  shown: number | null;
  error: string | null;
  /** The release the flows name being downloaded: its size, and how many bytes have come. */
  gettingRunner: { size: number; done: number } | null;
  /** What the computer said when downloading it failed, for the details, until it is tried again. */
  runnerFailed: string | null;
  /** What an older release gets before its first run, while it is got, or why it could not be. */
  tools: ToolsState | null;
}

/** How getting an older release's tools goes, as the panel shows it: `bytes` is about how much. */
export type ToolsState =
  | { state: "getting"; bytes: number; done: number; total: number }
  | { state: "failed"; bytes: number; details: string };

/** The runs kept. */
export const MAX_RUNS = 20;

/** How often a download is asked how far it has come. */
const PROGRESS_EVERY = 200;

/** A release to download, as one. */
const keyOf = (get: RunnerGet) => `${get.repository}@${get.commit}#${get.asset}:${get.size}`;

/** How long the second click of a double click may take. */
const DOUBLE_CLICK = 400;

const NONE: ReadonlySet<string> = new Set();

/** The run being started or followed. */
interface Active {
  source: SourceId;
  /** Its place at the host; null while there is none. */
  run: number | null;
  /** Nobody wants it any more: nothing more of it starts. */
  cancelled: boolean;
  /** It is being stopped, so that it can no longer be read is no news. */
  ending: boolean;
  /** Tries again to stop a runner that did not end. */
  retry: (() => void) | null;
  /** The orders, one after another. */
  giving: Promise<void>;
  /** The breakpoints the runner is known to have, and how many orders with others are under way. */
  confirmed: ReadonlySet<string>;
  setting: number;
  /** Resolves once its runner is gone. */
  done: Promise<void>;
  /** The setup of its source it was started in: once that is over, nothing more of it starts. */
  setup: number;
  /** Until its run is asked for: what it needs is looked for, or got. */
  settingUp: boolean;
  /** Resolves once it is stopped, so that nothing it waits for in its setup holds the stop. */
  halted: Promise<void>;
  halt: () => void;
}

/**
 * The runs of this session and what the next is made with. It follows one run at a time and
 * sends it only the orders that may be sent then, so a click too many ends no pause by mistake.
 */
export class RunSession {
  private state: RunSessionState = {
    form: { mode: null, version: null, against: null },
    status: null,
    about: null,
    project: null,
    recording: null,
    readingRecording: null,
    breakpoints: new Map(),
    standIns: new Map(),
    drafts: new Map(),
    runs: [],
    starting: false,
    going: null,
    held: false,
    shown: null,
    error: null,
    gettingRunner: null,
    runnerFailed: null,
    tools: null,
  };
  /** The release whose download failed: it is not tried again until asked. */
  private refused: string | null = null;
  /** The release being downloaded: one at a time. */
  private getting: string | null = null;
  /** The release downloaded last: not downloaded again by itself. */
  private got: string | null = null;
  private readonly listeners = new Set<() => void>();
  /** Tries again what getting the tools held up, for that source. */
  private afterTools: { source: SourceId; again: () => void; setup: number } | null = null;
  /**
   * Each source's setup, counted: a stop, or leaving the source, makes the next one. What was asked
   * for in an earlier one (getting the tools, trying again, the run after them) starts nothing.
   */
  private readonly setups = new Map<SourceId, number>();
  private looks = 0;
  private count = 0;
  private active: Active | null = null;
  private holding: ReturnType<typeof setTimeout> | undefined;
  private reading: AbortController | null = null;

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

  /** The product checkout last asked about, for this source. */
  private productOf(source: SourceId): string | undefined {
    return this.state.about?.source === source ? this.state.about.product : undefined;
  }

  /** Whether the source has a runner, as far as it is known; null until the answer is in. */
  statusOf(source: SourceId): RunnerStatus | null {
    return this.state.about?.source === source ? this.state.status : null;
  }

  /** Asks whether the source has a runner here. What another one can do says nothing of it. */
  async look(source: SourceId, product = this.productOf(source)): Promise<void> {
    const at = ++this.looks;
    const { about } = this.state;
    if (about?.source !== source || about.product !== product) {
      // Another source, or another checkout of it: the setup of the one left goes with it.
      if (about) this.leave(about.source);
      this.set({ status: null, about: { source, product } });
    }
    let status: RunnerStatus;
    try {
      status = await this.runner.runnerStatus(source);
    } catch (e) {
      status = { state: "missing", why: `Could not look for the runner: ${failure(e)}` };
    }
    if (at !== this.looks) return;
    this.set({ status });
    // The release the flows name is downloaded without asking, unless that failed: then only when
    // asked again.
    const get = status.state === "missing" ? status.get : undefined;
    const key = get ? keyOf(get) : null;
    if (key && key !== this.refused && key !== this.got) void this.getRunner(source);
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

  /** Asks for the program that runs the source's flows, or goes back to the checkout's own. */
  async pickRunner(source: SourceId, from: "dialog" | "checkout" = "dialog"): Promise<void> {
    try {
      if (from === "checkout") await this.runner.forgetRunner(source);
      else if (!(await this.runner.pickRunner(source))) return;
      // Another source may be shown by now, whose answer this is not.
      if (this.state.about?.source !== source) return;
      this.set({ error: null });
      await this.look(source);
    } catch (e) {
      this.fail(`That program cannot run the flows: ${failure(e)}`);
    }
  }

  async pickRecording(source: SourceId): Promise<void> {
    let reading: AbortController | null = null;
    try {
      const picked = await this.runner.pickRecording();
      if (!picked) return;
      this.reading?.abort();
      reading = new AbortController();
      this.reading = reading;
      this.set({ readingRecording: 0, error: null });
      const { id, path, text } = picked;
      const state = await readRecording(source, text, {
        signal: reading.signal,
        onProgress: (part) => this.set({ readingRecording: part }),
      });
      this.set({ recording: { id, path, state } });
    } catch (e) {
      // One picked after it is read instead.
      if (reading?.signal.aborted) return;
      this.set({ error: `Could not read the recording: ${failure(e)}` });
    }
    if (reading && this.reading === reading) {
      this.reading = null;
      this.set({ readingRecording: null });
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

  private setStandIns(flowId: string, all: StandIns, drafts: readonly Draft[] = []): void {
    this.set({
      standIns: new Map(this.state.standIns).set(flowId, all),
      drafts: new Map(this.state.drafts).set(flowId, drafts),
    });
  }

  draftsOf(flowId: string): readonly Draft[] {
    return this.state.drafts.get(flowId) ?? [];
  }

  /** By flow, the stand-ins as they were last saved to a file or read from one. */
  private readonly savedStandIns = new Map<string, string>();

  /**
   * The flows whose stand-in results are not as they were last saved or read, or have outputs
   * that cannot be read yet: a restart of the editor would lose them.
   */
  unsavedStandIns(): string[] {
    const flows = new Set([...this.state.standIns.keys(), ...this.state.drafts.keys()]);
    return [...flows].filter((flowId) => {
      if (this.draftsOf(flowId).length) return true;
      const given = this.state.standIns.get(flowId) ?? new Map();
      const saved = this.savedStandIns.get(flowId);
      if (saved === undefined) return given.size > 0;
      return standInsText(flowId, given) !== saved;
    });
  }

  /** Keeps outputs that cannot be read, so that they are seen to be wrong; null once they can. */
  setDraft(flowId: string, step: string, visit: number, text: string | null): void {
    const rest = this.draftsOf(flowId).filter((d) => d.step !== step || d.visit !== visit);
    const drafts = text === null ? rest : [...rest, { step, visit, text }];
    this.set({ drafts: new Map(this.state.drafts).set(flowId, drafts) });
  }

  /** Why the stand-ins cannot be given to the source's runner, or saved (`source` null). */
  standInsProblem(flowId: string, source: SourceId | null): string | null {
    const [draft] = this.draftsOf(flowId);
    if (draft) return `The outputs for ${draft.step} are not a JSON object: fix them first.`;
    const given = this.state.standIns.get(flowId);
    if (source === null || !given?.size) return null;
    try {
      toRunnerFile(source, flowId, given);
      return null;
    } catch (e) {
      return `Stand-in for ${failure(e)}.`;
    }
  }

  /** What a step reports in the next runs; null for its normal result. */
  setStandIn(flowId: string, step: string, to: StepStandIns | null): void {
    const all = new Map(this.state.standIns.get(flowId));
    if (to) all.set(step, to);
    else all.delete(step);
    const visits = to?.results ? ("every" in to.results ? 1 : to.results.visits.length) : 0;
    const drafts = this.draftsOf(flowId).filter((d) => d.step !== step || d.visit < visits);
    this.setStandIns(flowId, all, drafts);
  }

  async saveStandIns(flowId: string): Promise<void> {
    const text = standInsText(flowId, this.state.standIns.get(flowId) ?? new Map());
    try {
      const path = await this.runner.saveStandIns(`${flowId}-stand-ins.json`, text);
      if (path !== null) {
        this.savedStandIns.set(flowId, text);
        this.set({});
      }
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
      this.savedStandIns.set(flowId, standInsText(flowId, read.standIns));
      this.setStandIns(flowId, read.standIns);
    } catch (e) {
      this.fail(`The stand-in results were not loaded: ${failure(e)}`);
    }
  }

  private running(): RunRecord | undefined {
    return this.state.runs.find((r) => r.id === this.state.going);
  }

  /** What its runner takes in this kind of run. */
  private takes(run: RunRecord): ModeSupports | undefined {
    return run.supports.modes[run.mode];
  }

  /** The orders that may be given to a run now. */
  mayOrder(run: RunRecord): ReadonlySet<OrderName> {
    if (run.id !== this.state.going) return new Set();
    const state = live(run);
    // Between two versions there is no runner, and there will be one.
    if (hasExited(state)) return new Set<OrderName>(this.active?.cancelled ? [] : ["abort"]);
    const may = orders(state, this.takes(run)?.orders ?? []);
    if (this.state.held) {
      may.delete("resume");
      may.delete("step");
    }
    return may;
  }

  /** Gives an order to the run that is going, if it may be given now. */
  order(type: "resume" | "step" | "pause" | "abort"): void {
    const run = this.running();
    if (type === "abort" && this.active && (!run || hasExited(live(run)))) {
      this.stop().catch((e) => this.fail(`The run did not stop: ${failure(e)}`));
      return;
    }
    this.send({ type });
  }

  private send(order: Order): void {
    const run = this.running();
    const a = this.active;
    if (!run || !a || !this.mayOrder(run).has(order.type)) return;
    if (order.type === "resume" || order.type === "step") this.hold();
    this.add(run.id, [{ kind: "order", order: order.type }]);
    if (order.type !== "abort") {
      if (order.type === "breakpoints") a.setting++;
      a.giving = a.giving.then(() => this.give(a, run, order));
    } else if (a.retry) a.retry();
    // It does not wait for an order the runner is slow to take.
    else void this.give(a, run, order);
  }

  /** Has the host write the order. What it changes is noted once it is written, not before. */
  private async give(a: Active, run: RunRecord, order: Order): Promise<void> {
    const all = order.type === "breakpoints" ? this.breakpointsOf(run.flowId) : NONE;
    if (order.type === "breakpoints") a.setting--;
    try {
      const line = await this.runner.sendOrder(a.run as number, order);
      this.add(run.id, [{ kind: "sent", order: order.type, line }]);
      if (order.type === "breakpoints") a.confirmed = all;
      return;
    } catch (e) {
      // It ended on its own first: there is nothing left to order.
      const now = this.state.runs.find((r) => r.id === run.id);
      if (!now || this.active !== a || hasExited(live(now))) return;
      const why = failure(e);
      if (order.type !== "abort") {
        this.add(run.id, [{ kind: "unsent", order: order.type, why }]);
        // Those set since then are still to be given, all of them.
        if (order.type === "breakpoints" && !a.setting) {
          this.set({ breakpoints: new Map(this.state.breakpoints).set(run.flowId, a.confirmed) });
        }
        this.fail(`“${ORDERS[order.type]}” did not reach the runner: ${why}`);
        return;
      }
      this.add(run.id, [
        { kind: "note", text: `the abort did not reach the runner, so it is stopped: ${why}` },
      ]);
    }
    a.ending = true;
    try {
      await this.runner.stopRun(a.run as number);
    } catch (e) {
      this.add(run.id, [{ kind: "unsent", order: "abort", why: failure(e) }]);
      this.fail(`The runner has not ended: ${failure(e)}`);
    }
  }

  /**
   * Stops whatever is being started or is going, and resolves once its runner is gone. Rejects
   * when it is not: the run then goes on, and may be stopped again. With `source`, only a run of
   * that source.
   */
  async stop(source?: SourceId): Promise<void> {
    // Tools that could not be got are for the run that was asked for: not tried again for it.
    this.endSetup(source);
    const a = this.active;
    if (!a || (source !== undefined && a.source !== source)) return;
    a.cancelled = true;
    a.ending = true;
    a.halt();
    // Tools being got for it: npm is stopped, with all it started, and lets go of what it held.
    if (this.state.tools?.state === "getting") {
      await this.runner.stopTools?.(a.source).catch(() => {});
    }
    const { going } = this.state;
    if (going !== null) this.add(going, [{ kind: "order", order: "abort" }]);
    if (a.run !== null) {
      try {
        await this.runner.stopRun(a.run);
      } catch (e) {
        if (going !== null) {
          this.add(going, [{ kind: "unsent", order: "abort", why: failure(e) }]);
        }
        throw e;
      }
      a.retry?.();
    }
    await a.done;
  }

  private hold(): void {
    clearTimeout(this.holding);
    this.set({ held: true });
    this.holding = setTimeout(() => this.set({ held: false }), DOUBLE_CLICK);
  }

  /** More happened in the run at the host: in the part it is about, or in both. */
  private add(id: number, entries: readonly RunEntry[]): void {
    const about = (run: RunRecord, i: number) => {
      if (!run.together) return i === run.parts.length - 1 ? entries : [];
      const side = i === 0 ? "a" : "b";
      return entries.filter(
        (e) => e.kind !== "event" || e.event.run === undefined || e.event.run === side,
      );
    };
    this.change(id, (r) => ({
      ...r,
      parts: r.parts.map((p, i) => {
        const state = reduceRun(p.state, about(r, i));
        return state === p.state ? p : { ...p, state };
      }),
    }));
  }

  private change(id: number, to: (run: RunRecord) => RunRecord): void {
    this.set({ runs: this.state.runs.map((r) => (r.id === id ? to(r) : r)) });
  }

  /** Shows one of the versions a replay was made with. */
  showPart(id: number, part: number): void {
    this.change(id, (r) => ({ ...r, part }));
  }

  /**
   * Downloads the release of the source's runner that its status offers, once, saying how far it
   * has come. Done by itself when the status offers one; "Try again" after a failure.
   */
  async getRunner(source: SourceId): Promise<void> {
    const status = this.statusOf(source);
    const get = status?.state === "missing" ? status.get : undefined;
    const { getRunner, readRunner } = this.runner;
    // One at a time: once it ends, what the flows name then is looked for again.
    if (!get || !getRunner || this.getting !== null) return;
    const key = keyOf(get);
    this.getting = key;
    this.refused = null;
    this.set({ gettingRunner: { size: get.size, done: 0 }, runnerFailed: null, error: null });
    let over = false;
    const follow = async () => {
      while (readRunner && !over) {
        await new Promise((r) => setTimeout(r, PROGRESS_EVERY));
        if (over) return;
        const done = await readRunner.call(this.runner, source).catch(() => null);
        if (!over && done !== null) this.set({ gettingRunner: { size: get.size, done } });
      }
    };
    void follow();
    try {
      await getRunner.call(this.runner, source, get);
      this.got = key;
    } catch (e) {
      this.refused = key;
      this.set({ runnerFailed: failure(e) });
    } finally {
      over = true;
      this.getting = null;
      this.set({ gettingRunner: null });
    }
    // The flows may name another release by now: that one is downloaded, if it is not kept.
    if (this.state.about?.source === source) await this.look(source);
  }

  /**
   * "Try again" after a download failed: what the flows name now is looked for first, and that is
   * downloaded, never what was offered before.
   */
  async getRunnerAgain(source: SourceId): Promise<void> {
    this.refused = null;
    this.got = null;
    this.set({ runnerFailed: null });
    await this.look(source);
  }

  /**
   * Gets what an older release of the runner gets before its first run, saying how far it has
   * come: whether they are there now. When they are not, `again` is what "Try again" does.
   */
  /** Which setup of `source` this is. */
  private setupOf(source: SourceId): number {
    const n = this.setups.get(source);
    if (n !== undefined) return n;
    this.setups.set(source, 0);
    return 0;
  }
  /** The setup of `source`, or of every source, is over: a try again, waiting or on its way, is dropped. */
  private endSetup(source?: SourceId): void {
    if (source !== undefined) this.setups.set(source, this.setupOf(source) + 1);
    else for (const [s, n] of this.setups) this.setups.set(s, n + 1);
    if (this.afterTools && (source === undefined || this.afterTools.source === source)) {
      this.afterTools = null;
      this.set({ tools: null });
    }
  }
  /**
   * `source` is no longer shown, whatever panel was: its setup ends, and a run of it still being
   * set up is stopped, with the tools being got for it. A run that is going goes on.
   */
  leave(source: SourceId): void {
    this.endSetup(source);
    if (this.active?.source === source && this.active.settingUp) {
      this.stop(source).catch(() => {});
    }
  }
  /** Whether nothing more of `a` starts: it was stopped, or the setup it was started in is over. */
  private over(a: Active): boolean {
    return a.cancelled || this.setupOf(a.source) !== a.setup;
  }
  private async getTools(a: Active, bytes: number, again: () => void): Promise<boolean> {
    const { getTools, readTools, toolsEpoch } = this.runner;
    if (!getTools || !readTools || !toolsEpoch) return true;
    const { source, setup } = a;
    const over = () => this.over(a);
    this.afterTools = null;
    this.set({ tools: { state: "getting", bytes, done: 0, total: 0 }, error: null });
    const given = () => {
      this.set({ tools: null });
      return false;
    };
    const failed = (details: string) => {
      if (over()) return given();
      this.afterTools = { source, again, setup };
      this.set({ tools: { state: "failed", bytes, details } });
      // What the flows name now may need nothing got first: then that is what is offered. Only for
      // the source still shown, and in the same setup.
      if (this.state.about?.source !== source) return false;
      void this.look(source).then(() => {
        if (this.afterTools?.setup !== setup || this.afterTools.source !== source) return;
        const now = this.statusOf(source);
        if (!(now?.state === "ready" && now.tools)) {
          this.afterTools = null;
          this.set({ tools: null });
        }
      });
      return false;
    };
    try {
      // The host's count of stops, as this start begins: a stop after it, even one the host runs
      // before this start, leaves the start nothing to do.
      const since = await toolsEpoch.call(this.runner, source);
      if (over()) return given();
      await getTools.call(this.runner, source, since);
      // Stopped while the start was still on its way: the host started nothing then, and is told
      // again all the same.
      if (over()) {
        await this.runner.stopTools?.(source).catch(() => {});
        return given();
      }
      for (;;) {
        if (over()) return given();
        const p = await readTools.call(this.runner, source);
        if (over()) return given();
        if (p.state === "failed") return failed(p.details);
        if (p.state === "ready") break;
        this.set({ tools: { state: "getting", bytes, done: p.done, total: p.total } });
      }
    } catch (e) {
      return failed(failure(e));
    }
    this.set({ tools: null });
    if (over() || this.state.about?.source !== source) return false;
    await this.look(source);
    return !over();
  }
  toolsAgain(): void {
    const after = this.afterTools;
    this.afterTools = null;
    if (!after) return;
    this.set({ tools: null });
    const { source, setup } = after;
    if (this.setupOf(source) !== setup || this.state.about?.source !== source) return;
    after.again();
  }
  /**
   * Starts a run. It is being started from the first moment, its setup too, and ends that of any
   * earlier start of its source. `again`: tried again, so the status is looked for first.
   */
  async start(opts: StartOptions, again = false): Promise<void> {
    if (this.active) return;
    this.endSetup(opts.source);
    let finished = () => {};
    let halt = () => {};
    const a: Active = {
      source: opts.source,
      run: null,
      cancelled: false,
      ending: false,
      retry: null,
      giving: Promise.resolve(),
      confirmed: this.breakpointsOf(opts.flowId),
      setting: 0,
      done: new Promise((r) => {
        finished = r;
      }),
      setup: this.setupOf(opts.source),
      settingUp: true,
      halted: new Promise((r) => {
        halt = r;
      }),
      halt: () => halt(),
    };
    this.active = a;
    // Being started from now on, its setup too: Cancel stops it.
    this.set({ starting: true, error: null });
    try {
      // As the release the flows name now needs.
      if (again) await Promise.race([this.look(opts.source), a.halted]);
      if (this.over(a)) return;
      const status = this.statusOf(opts.source);
      if (status?.state === "ready" && status.tools) {
        const retry = () => void this.start(opts, true);
        if (!(await this.getTools(a, status.tools.bytes, retry))) return;
      }
      if (this.over(a)) return;
      a.settingUp = false;
      await this.runAll(a, opts);
    } catch (e) {
      if (!a.cancelled) this.fail(`The run did not start: ${failure(e)}`);
      // Something it needs is gone since it was looked for: the panel lists what it lacks now.
      const gone = e instanceof HostError && e.kind === "no-runner";
      if (gone && this.state.about?.source === opts.source) void this.look(opts.source);
    } finally {
      this.active = null;
      clearTimeout(this.holding);
      this.set({ starting: false, going: null, held: false });
      finished();
    }
  }

  private async runAll(a: Active, opts: StartOptions): Promise<void> {
    const { project, about } = this.state;
    const status = about?.product === opts.product ? this.statusOf(opts.source) : null;
    const recording = recordingOf(this.state, opts.source);
    const takes = status?.state === "ready" ? status.supports.modes[opts.mode] : undefined;
    if (!takes) throw new Error("this source has no runner for that here");
    const given = takes.standIns ? this.state.standIns.get(opts.flowId) : undefined;
    const problem = takes.standIns ? this.standInsProblem(opts.flowId, opts.source) : null;
    if (problem) throw new Error(problem);
    const id = ++this.count;
    const has = new Set(opts.stages);
    const together = takes.versions && opts.versions.length > 1;
    let texts: string[] | undefined;
    for (let n = 0; n < (together ? 1 : opts.versions.length); n++) {
      const started = await this.launch(a, async () => {
        // All of them before the first starts: a replay is not made half.
        texts ??= await Promise.all(
          opts.versions.map(async ({ definition: d }) => (typeof d === "string" ? d : await d())),
        );
        const about = {
          mode: opts.mode,
          definition: texts[n] as string,
          ...(together ? { against: texts[1] as string } : {}),
          ...(opts.engine === undefined ? {} : { engine: opts.engine }),
          breakpoints: [...this.breakpointsOf(opts.flowId)].filter((s) => has.has(s)),
          step: opts.step,
          ...(takes.project && project ? { project: project.id } : {}),
          ...(opts.mode === "replay" && recording ? { recording: recording.id } : {}),
          ...(given?.size ? { standIns: toRunnerFile(opts.source, opts.flowId, given) } : {}),
        };
        a.confirmed = this.breakpointsOf(opts.flowId);
        return opts.source === "lite"
          ? { ...about, source: opts.source, workflow: opts.workflow ?? "" }
          : { ...about, source: opts.source };
      });
      if (!started) return;
      const parts = opts.versions.slice(n, together ? undefined : n + 1).map(
        (v, i): RunPart => ({
          label: v.label,
          definition: texts?.[n + i] as string,
          state: startRun(opts.source, opts.mode),
        }),
      );
      if (n === 0) {
        const record: RunRecord = {
          id,
          source: opts.source,
          checkout: opts.checkout,
          product: opts.product,
          mode: opts.mode,
          flowId: opts.flowId,
          simulated: started.simulated,
          supports: started.supports,
          at: Date.now(),
          parts,
          together,
          part: null,
          ...(opts.engine === undefined ? {} : { engine: opts.engine }),
          ...(takes.project && project ? { project: project.path } : {}),
          ...(opts.mode === "replay" && recording ? { recording } : {}),
          ...(given?.size ? { standIns: given.size } : {}),
        };
        this.set({
          runs: [record, ...this.state.runs].slice(0, MAX_RUNS),
          starting: false,
          going: id,
          shown: id,
        });
        this.hold();
      } else {
        this.change(id, (r) => ({
          ...r,
          simulated: r.simulated || started.simulated,
          parts: [...r.parts, ...parts],
        }));
      }
      await this.follow(a, id, opts.source);
      const ended = this.state.runs.find((r) => r.id === id)?.parts.at(-1)?.state;
      if (a.cancelled || ended?.status === "aborted") return;
    }
  }

  /**
   * Takes a place for a run and starts it there: null when it was given up meanwhile. The place
   * comes first, so that there is something to stop from the beginning.
   */
  private async launch(a: Active, request: () => Promise<RunRequest>): Promise<Started | null> {
    a.run = null;
    const run = await this.runner.reserveRun();
    a.run = run;
    try {
      if (!a.cancelled) {
        const what = await request();
        if (!a.cancelled) {
          const started = await this.runner.startRun(run, what);
          if (!a.cancelled) return started;
        }
      }
    } catch (e) {
      await this.runner.stopRun(run).catch(() => {});
      throw e;
    }
    await this.runner.stopRun(run);
    return null;
  }

  /** Reads what the run writes until its runner has ended. */
  private async follow(a: Active, id: number, source: SourceId): Promise<void> {
    const run = a.run as number;
    let line = 0;
    for (;;) {
      let out: RunOutput[];
      try {
        out = await this.runner.readRun(run);
      } catch (e) {
        if (!a.ending) {
          const text = `the run can no longer be followed, so it is stopped: ${failure(e)}`;
          this.add(id, [{ kind: "note", text }]);
        }
        break;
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
    // Whatever it does now cannot be seen. It is over once it is gone, and not before.
    for (;;) {
      try {
        await this.runner.stopRun(run);
        this.add(id, [{ kind: "exit", code: null }]);
        return;
      } catch (e) {
        const why = failure(e);
        this.add(id, [
          { kind: "note", text: `the runner has not ended: ${why}. Abort tries again` },
          { kind: "unsent", order: "abort", why },
        ]);
      }
      await new Promise<void>((r) => {
        a.retry = r;
      });
      a.retry = null;
    }
  }
}

/** The recorded run picked, when it is one of the source's. */
export const recordingOf = (s: RunSessionState, source: SourceId): Recording | null =>
  s.recording?.state.source === source ? s.recording : null;

const ORDERS: Record<Exclude<OrderName, "abort">, string> = {
  resume: "Resume",
  step: "Step",
  pause: "Pause",
  breakpoints: "Breakpoints",
};

/** The part the runner is at: the first that has not ended, or the last. */
const live = (run: RunRecord): RunState =>
  (run.parts.find((p) => !hasExited(p.state)) ?? (run.parts.at(-1) as RunPart)).state;

/** The part shown. */
export const partOf = (run: RunRecord): RunPart =>
  run.parts[run.part ?? run.parts.length - 1] ?? (run.parts[0] as RunPart);

type Compared = { a: string; b: string; diff: RunDiff } | null;
/** A run's record is made anew when it changes, so each is compared once. */
const compared = new WeakMap<RunRecord, Compared>();

/** A replay's comparison: with its recording, or one version with the other. */
export function comparisonOf(run: RunRecord): Compared {
  const known = compared.get(run);
  if (known !== undefined) return known;
  const c = compare(run);
  compared.set(run, c);
  return c;
}

function compare(run: RunRecord): Compared {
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
  run.simulated || run.parts.some((p) => p.state.simulated) || !!run.recording?.state.simulated;

/** Whether the runner of every part has ended. */
export const hasEnded = (run: RunRecord): boolean => run.parts.every((p) => hasExited(p.state));
