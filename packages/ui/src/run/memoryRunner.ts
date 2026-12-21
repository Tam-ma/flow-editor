import type { SourceId } from "@flow-editor/core";
import {
  controlLine,
  type Order,
  type Picked,
  type PickedRecording,
  type RunnerGet,
  type RunnerHost,
  type RunnerStatus,
  type RunOutput,
  type RunRequest,
  type Started,
  type ToolsProgress,
} from "@flow-editor/runner";
import { type SimulatedRun, simulateRun } from "@flow-editor/runner/simulated";
import { HostError } from "../host.ts";
import { mismatch, playRun, type Recorded } from "./playedRun.ts";

const APP = "/Applications/Tamma Flow Editor.app/Contents";
/** Where the editor keeps the release the flows name: flow-runner-db3f458, which brings its own
 * wrangler, on a made-up computer. */
const DB3F458 = "db3f458cf528c262adcd00e78d3bef94f92423a8";
const KEPT = `/Users/owner/Library/Application Support/ma.tam.flow-editor/tooling/lite/runner/${DB3F458}.1/tamma-flow-runner-aarch64-apple-darwin`;

/** Lite's runner as the installed app finds it, for a test that plays what it wrote: the release
 * the flows name, with the Node that came with the editor. */
export const liteReady = (): Extract<RunnerStatus, { state: "ready" }> => ({
  state: "ready",
  simulated: false,
  program: {
    path: `${KEPT}/tamma-brain-flows`,
    from: "release",
    version: "db3f458, engine 3",
    uses: [
      { name: "Worker", path: `${KEPT}/lite-worker` },
      { name: "Node", path: `${APP}/Resources/lite-runner/node` },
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

/** An older release, flow-runner-8caf437, kept the same way: it brings no wrangler, and its npx
 * gets one on its first run on a computer, which the editor gets first. */
export const liteOlder = (): Extract<RunnerStatus, { state: "ready" }> => {
  const kept = KEPT.replace(DB3F458, "8caf437077de09f30c3c34797c61b91f8dc4be0b");
  return {
    ...liteReady(),
    program: {
      path: `${kept}/tamma-brain-flows`,
      from: "release",
      version: "8caf437, engine 3",
      uses: [
        { name: "Worker", path: `${kept}/lite-worker` },
        { name: "Node", path: `${APP}/Resources/lite-runner/node` },
      ],
    },
  };
};

interface Going {
  source: SourceId;
  sim: Pick<SimulatedRun, "done" | "inputEnded">;
  /** Gives it an order, and the line it comes as. */
  take: (order: Order, line: string) => void;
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
  /**
   * What there is of Lite's: its status, and a recorded run to play, never one made up here. `tools`:
   * what getting an older release's tools says at each read, the last one for ever after.
   * `getFails`: why downloading its release fails. `downloads`: the bytes that have come at each
   * read while it is downloaded, which ends once all are read; with `holdGet`, it never ends and
   * the last stays.
   */
  lite: {
    status: RunnerStatus;
    play: Recorded | null;
    tools?: ToolsProgress[];
    getFails?: string;
    downloads?: number[];
    holdGet?: boolean;
  } | null = null;
  /** The releases asked for. */
  readonly got: { source: SourceId; get: RunnerGet }[] = [];
  /** How many times the tools were asked for, and stopped. */
  toolsAsked = 0;
  toolsStopped = 0;
  /** Whether npm is going, as the host has it: not once a stop came, even before its start was done. */
  toolsGoing = false;
  /** A start of the tools takes until then, as one still looking for the runner. */
  toolsStartAfter: Promise<void> | null = null;
  /** A start of the tools is first looked at then, as Tauri queues it while a stop runs at once. */
  toolsQueued: Promise<void> | null = null;
  /** The count of stops each start was made under. */
  readonly toolsSince: number[] = [];
  /** Looking for a runner takes until then. */
  statusAfter: Promise<void> | null = null;
  /** The host's mark of stops: a start that sees one come after it began starts nothing. */
  private toolsStops = 0;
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
    if (this.statusAfter) await this.statusAfter;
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

  async getRunner(source: SourceId, get: RunnerGet): Promise<void> {
    this.got.push({ source, get });
    const lite = source === "lite" ? this.lite : null;
    if (!lite) throw new HostError("invalid", `${source} has no release to get`);
    if (lite.getFails) throw new HostError("io", lite.getFails);
    while (lite.holdGet || lite.downloads?.length) await new Promise((r) => setTimeout(r, 20));
    // Kept, when it is still the release the flows name.
    const now = lite.status.state === "missing" ? lite.status.get : undefined;
    if (now && now.asset === get.asset && now.commit === get.commit) lite.status = liteReady();
  }

  async readRunner(source: SourceId): Promise<number | null> {
    const lite = source === "lite" ? this.lite : null;
    const list = lite?.downloads;
    if (!list?.length) return null;
    return (lite?.holdGet && list.length === 1 ? list[0] : list.shift()) ?? null;
  }

  async toolsEpoch(source: SourceId): Promise<number> {
    if (source !== "lite" || !this.lite) throw new HostError("invalid", "only Lite's");
    return this.toolsStops;
  }

  async getTools(source: SourceId, since: number): Promise<void> {
    if (source !== "lite" || !this.lite) throw new HostError("invalid", "only Lite's");
    this.toolsAsked++;
    this.toolsSince.push(since);
    if (this.toolsQueued) await this.toolsQueued;
    if (this.toolsStartAfter) await this.toolsStartAfter;
    // As the host, under its lock right before npx: not once a stop came since.
    if (this.toolsStops === since) this.toolsGoing = true;
  }

  async stopTools(source: SourceId): Promise<void> {
    if (source !== "lite" || !this.lite) throw new HostError("invalid", "only Lite's");
    this.toolsStopped++;
    this.toolsStops++;
    this.toolsGoing = false;
  }

  async readTools(source: SourceId): Promise<ToolsProgress> {
    const lite = source === "lite" ? this.lite : null;
    if (!lite?.tools?.length) return { state: "ready" };
    const said = lite.tools.length > 1 ? lite.tools.shift() : lite.tools[0];
    const now = said ?? { state: "ready" };
    if (now.state === "ready" && lite.status.state === "ready") {
      const { tools: _, ...rest } = lite.status;
      lite.status = rest;
    }
    // As a read waits a while for something new.
    await new Promise((r) => setTimeout(r, 20));
    return now;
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
    if (status.state !== "ready") {
      const needs = status.state === "missing" ? (status.needs ?? []) : [];
      throw new HostError("no-runner", [status.why, ...needs.map((n) => n.what)].join(" "));
    }
    if (this.runs.get(run) !== null) throw new Error("the run was stopped before it started");
    const recording = this.recordings.get(request.recording ?? "");
    let ended = () => {};
    const going: Going = {
      out: [...this.extra],
      wake: () => {},
      source: request.source,
      sim: undefined as never,
      take: undefined as never,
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
    if (played) {
      const other = mismatch(played, request);
      if (other) throw new Error(`the recorded run is not the one asked for: ${other}`);
      const run = playRun(played, emit);
      going.sim = run;
      going.take = (order) => run.order(order);
    } else {
      const run = simulateRun({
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
      going.sim = run;
      going.take = (_, line) => run.order(line);
    }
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
    going.take(order, line);
    this.orders.push(line);
    // As the host does after a while with one that does not end.
    if (order.type === "abort" && this.hangs) going.end(null);
    return line;
  }
}
