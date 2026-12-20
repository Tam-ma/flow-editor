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
  type Started,
} from "@flow-editor/runner";
import { type SimulatedRun, simulateRun } from "@flow-editor/runner/simulated";

/** What a run that was recorded wrote, and the code it ended with. */
export interface Recorded {
  text: string;
  code: number;
}

/** Writes a recorded run's lines again. At each pause it waits for an order, whichever it is. */
function playRun(recorded: Recorded, emit: (line: string) => void): SimulatedRun {
  let wake = () => {};
  let given = 0;
  let gone = false;
  const order = () => {
    given++;
    wake();
  };
  return {
    order,
    inputEnded() {
      gone = true;
      wake();
    },
    done: Promise.resolve().then(async () => {
      for (const line of recorded.text.split("\n").filter(Boolean)) {
        emit(line);
        if (!line.includes('"type":"stage.paused"')) continue;
        while (!given && !gone) {
          await new Promise<void>((r) => {
            wake = r;
          });
        }
        if (gone) break;
        given--;
      }
      return recorded.code;
    }),
  };
}

/** Lite's runner as the app finds it, for a test that plays what it wrote. */
export const liteReady = (): RunnerStatus => ({
  state: "ready",
  simulated: false,
  program: {
    path: "/memory/tamma-brain/target/debug/tamma-brain-flows",
    picked: false,
    version: "engine 3",
    uses: [
      { name: "Worker", path: "/memory/tamma-brain/crates/tamma-brain-lite-worker/build" },
      { name: "Node", path: "/opt/homebrew/bin" },
    ],
  },
  supports: {
    modes: {
      "dry-run": other,
      sandbox: {
        ...other,
        standIns: {
          everyVisit: false,
          eachVisit: true,
          normalVisit: false,
          answers: true,
          whole: false,
        },
      },
      replay: other,
    },
    engine: true,
    validate: false,
  },
});

interface Going {
  source: SourceId;
  sim: SimulatedRun;
  out: RunOutput[];
  wake: () => void;
  /** Its process has ended, with this code. */
  end: (code: number | null) => void;
  ended: Promise<void>;
  alive: boolean;
}

const orders = ["resume", "step", "pause", "abort", "breakpoints"] as const;
const other = { orders, project: false, standIns: null, versions: false, script: false };

/**
 * The runner of the in-memory host: the simulated one, inside the page. Pickers answer from
 * {@link next}, which a test sets before it clicks. Every run it makes says it is simulated.
 */
export class MemoryRunner implements RunnerHost {
  status: RunnerStatus = {
    state: "ready",
    simulated: true,
    supports: {
      modes: {
        "dry-run": {
          ...other,
          project: true,
          standIns: {
            everyVisit: true,
            eachVisit: false,
            normalVisit: false,
            answers: false,
            whole: true,
          },
        },
        sandbox: other,
        replay: other,
      },
      engine: true,
      validate: false,
    },
  };
  readonly next: {
    project?: string | null;
    recording?: { path: string; text: string } | null;
    standIns?: { path: string; text: string } | null;
    /** The status once the owner has picked a program, or why it is none. */
    runner?: RunnerStatus | Error | null;
  } = {};
  /** What there is of Lite's: its status, and a recorded run to play, never one made up here. */
  lite: { status: RunnerStatus; play: Recorded | null } | null = null;
  /** The stand-in results saved, by file name. */
  readonly saved = new Map<string, string>();
  /** What was asked to run, and the lines sent to the runner, in order. */
  readonly requests: RunRequest[] = [];
  readonly orders: string[] = [];
  /** The next run does not start, for this reason. */
  failNext: Error | null = null;
  /** The next order is not written, or the next stop does not end the runner. */
  failOrder: Error | null = null;
  failStop: Error | null = null;
  /** A start takes until then. */
  startAfter: Promise<void> | null = null;
  /** A runner that does not end after its last event, or that writes none. */
  hangs = false;
  silent = false;
  /** Output that comes first in every run, for a test. */
  extra: RunOutput[] = [];
  private broken: Error | null = null;
  private readonly recordings = new Map<string, string>();
  /** The runs with a place, by id; null for one not started. */
  private readonly runs = new Map<number, Going | null>();
  private count = 0;

  /** `stepMs`: how long a step seems to take. */
  constructor(readonly stepMs = 0) {}

  async runnerStatus(source: SourceId): Promise<RunnerStatus> {
    if (source === "desktop") return this.status;
    if (source === "lite" && this.lite) return this.lite.status;
    return { state: "missing", why: `Only the app can run ${source} flows, not this page.` };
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

  async pickRunner(source: SourceId): Promise<boolean> {
    const picked = this.next.runner ?? null;
    delete this.next.runner;
    if (picked instanceof Error) throw picked;
    if (!picked || source !== "desktop") return false;
    this.status = picked;
    return true;
  }

  async forgetRunner(): Promise<void> {
    if (this.status.state === "ready") {
      const { program: _, ...rest } = this.status;
      this.status = rest;
    }
  }

  /** How many runners are there now. */
  get alive(): number {
    return [...this.runs.values()].filter((r) => r?.alive).length;
  }

  async reserveRun(): Promise<number> {
    if (this.alive) throw new Error("a run is still going: abort it first");
    const id = ++this.count;
    this.runs.set(id, null);
    return id;
  }

  async startRun(run: number, request: RunRequest): Promise<Started> {
    this.requests.push(request);
    await this.startAfter;
    const why = this.failNext;
    this.failNext = null;
    if (why) throw why;
    const status = await this.runnerStatus(request.source);
    if (status.state !== "ready") throw new Error(status.why);
    if (this.runs.get(run) !== null) throw new Error("the run was stopped before it started");
    const recording = this.recordings.get(request.recording ?? "");
    let ended = () => {};
    const going: Going = {
      out: [...this.extra],
      wake: () => {},
      source: request.source,
      sim: undefined as never,
      alive: true,
      ended: new Promise((r) => {
        ended = r;
      }),
      end(code) {
        if (!going.alive) return;
        going.alive = false;
        put({ kind: "exit", code });
        ended();
      },
    };
    const put = (o: RunOutput) => {
      going.out.push(o);
      going.wake();
    };
    const { hangs, silent } = this;
    const emit = (text: string) => {
      if (!silent) put({ kind: "line", text });
    };
    const played = request.source === "lite" ? (this.lite?.play ?? { text: "", code: 2 }) : null;
    going.sim = played
      ? playRun(played, emit)
      : simulateRun({
          mode: request.mode,
          definition: request.definition,
          ...(request.against === undefined ? {} : { against: request.against }),
          ...(request.engine === undefined ? {} : { engine: request.engine }),
          breakpoints: request.breakpoints,
          step: request.step,
          stepMs: this.stepMs,
          ...(recording === undefined ? {} : { recording }),
          ...(request.standIns === undefined ? {} : { results: request.standIns }),
          emit,
        });
    // It may not go wrong, and if it does, the run has ended all the same.
    const over = (code: number | null) => {
      if (!hangs) going.end(code);
    };
    going.sim.done.then(over, () => over(null));
    this.runs.set(run, going);
    return { simulated: status.simulated, supports: status.supports };
  }

  async stopRun(run: number): Promise<void> {
    const why = this.failStop;
    this.failStop = null;
    if (why) throw why;
    const going = this.runs.get(run);
    if (going) {
      going.sim.inputEnded();
      going.end(null);
      await going.ended;
    }
    this.runs.delete(run);
    going?.wake();
  }

  /** Whoever reads a run now gets this failure. */
  breakReading(why: Error): void {
    this.broken = why;
    for (const r of this.runs.values()) r?.wake();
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
    if (!this.runs.has(run)) throw new Error("that run is over");
    return going.out.splice(0);
  }

  async sendOrder(run: number, order: Order): Promise<string> {
    const why = this.failOrder;
    this.failOrder = null;
    const going = this.runs.get(run);
    const line = controlLine(going?.source ?? "desktop", order);
    if (why) throw why;
    if (!going?.alive) throw new Error("the runner takes no more orders");
    this.orders.push(line);
    going.sim.order(line);
    // As the host does after a while with one that does not end.
    if (order.type === "abort" && this.hangs) going.end(null);
    return line;
  }
}
