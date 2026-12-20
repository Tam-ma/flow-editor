import type { SourceId } from "@flow-editor/core";
import {
  controlLine,
  type Order,
  type Picked,
  type PickedRecording,
  type RunnerHost,
  type RunnerStatus,
  type RunOutput,
  type RunRequest,
} from "@flow-editor/runner";
import { type SimulatedRun, simulateRun } from "@flow-editor/runner/simulated";

interface Going {
  sim: SimulatedRun;
  out: RunOutput[];
  wake: () => void;
}

/**
 * The runner of the in-memory host: the simulated one, inside the page. Pickers answer from
 * {@link next}, which a test sets before it clicks. Every run it makes says it is simulated.
 */
export class MemoryRunner implements RunnerHost {
  status: RunnerStatus = {
    state: "ready",
    simulated: true,
    supports: {
      modes: ["dry-run", "sandbox", "replay"],
      orders: ["resume", "step", "pause", "abort", "breakpoints"],
      project: true,
      engine: true,
      standIns: { modes: ["dry-run", "sandbox"], everyVisit: true, normalVisit: true },
      validate: false,
    },
  };
  readonly next: {
    project?: string | null;
    recording?: { path: string; text: string } | null;
    standIns?: { path: string; text: string } | null;
  } = {};
  /** The stand-in results saved, by file name. */
  readonly saved = new Map<string, string>();
  /** What was asked to run, and the lines sent to the runner, in order. */
  readonly requests: RunRequest[] = [];
  readonly orders: string[] = [];
  /** The next run does not start, for this reason. */
  failNext: Error | null = null;
  /** Output that comes first in every run, for a test. */
  extra: RunOutput[] = [];
  private broken: Error | null = null;
  private readonly recordings = new Map<string, string>();
  private readonly runs = new Map<number, Going>();
  private count = 0;

  /** `stepMs`: how long a step seems to take. */
  constructor(readonly stepMs = 0) {}

  async runnerStatus(source: SourceId): Promise<RunnerStatus> {
    if (source !== "desktop") {
      return { state: "missing", why: `The editor cannot run ${source} flows yet.` };
    }
    return this.status;
  }

  async pickProject(): Promise<Picked | null> {
    const path = this.next.project ?? null;
    delete this.next.project;
    return path === null ? null : { id: `pick-${++this.count}`, path };
  }

  async pickRecording(): Promise<PickedRecording | null> {
    const file = this.next.recording ?? null;
    delete this.next.recording;
    if (!file) return null;
    const id = `pick-${++this.count}`;
    this.recordings.set(id, file.text);
    return { id, ...file };
  }

  async saveStandIns(suggestedName: string, text: string): Promise<string | null> {
    this.saved.set(suggestedName, text);
    return `/saved/${suggestedName}`;
  }

  async openStandIns(): Promise<{ path: string; text: string } | null> {
    const file = this.next.standIns ?? null;
    delete this.next.standIns;
    return file;
  }

  async startRun(request: RunRequest): Promise<number> {
    this.requests.push(request);
    const why = this.failNext;
    this.failNext = null;
    if (why) throw why;
    const id = ++this.count;
    const recording = this.recordings.get(request.recording ?? "");
    const going: Going = { out: [...this.extra], wake: () => {}, sim: undefined as never };
    const put = (o: RunOutput) => {
      going.out.push(o);
      going.wake();
    };
    going.sim = simulateRun({
      mode: request.mode,
      definition: request.definition,
      ...(request.engine === undefined ? {} : { engine: request.engine }),
      breakpoints: request.breakpoints,
      step: request.step,
      stepMs: this.stepMs,
      ...(recording === undefined ? {} : { recording }),
      ...(request.standIns === undefined ? {} : { standIns: request.standIns }),
      emit: (text) => put({ kind: "line", text }),
    });
    void going.sim.done.then((code) => put({ kind: "exit", code }));
    this.runs.set(id, going);
    return id;
  }

  /** Whoever reads a run now gets this failure. */
  breakReading(why: Error): void {
    this.broken = why;
    for (const r of this.runs.values()) r.wake();
  }

  async readRun(run: number): Promise<RunOutput[]> {
    const going = this.runs.get(run);
    if (!going) throw new Error("that run is over");
    if (!going.out.length && !this.broken) {
      await new Promise<void>((r) => {
        going.wake = r;
      });
    }
    const why = this.broken;
    this.broken = null;
    if (why) throw why;
    return going.out.splice(0);
  }

  async sendOrder(run: number, order: Order): Promise<void> {
    const line = controlLine("desktop", order);
    this.orders.push(line);
    this.runs.get(run)?.sim.order(line);
  }
}
