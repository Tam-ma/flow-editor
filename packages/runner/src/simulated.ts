import { END, type FlowEdge, type FlowNode } from "@flow-editor/core";
import { conditions, desktopAdapter, desktopContract } from "@flow-editor/source-desktop";
import { compareRuns } from "./diff.ts";
import { parseStream } from "./events.ts";
import type { RunMode } from "./runner.ts";
import { type RunState, reduceRun, startRun } from "./state.ts";
import { asObject, asText, parsed } from "./values.ts";

/**
 * A runner that only acts one out: it reads a Desktop definition, walks its steps and writes
 * the events a runner would, with made-up outputs. Nothing runs. It speaks as Desktop's runner
 * will (tamma-desktop#963), so that the Run panel can be built and tested before that exists, and
 * every line it writes says `simulated`, so a run of it is never taken for a real one, also when
 * it was recorded.
 */
export interface SimulatedOptions {
  mode: RunMode;
  /** The definition's text. */
  definition: string;
  /** A second version to run after it: each line then says which of the two it is about. */
  against?: string;
  engine?: number;
  breakpoints?: readonly string[];
  /** Pause before every stage. */
  step?: boolean;
  /** `replay`: the recorded run's text. */
  recording?: string;
  /** Stand-in results, as Desktop's `--results` file: `{ <stageId>: { outcome, output } }`. */
  results?: string;
  /** Takes each line written, without its line end. */
  emit: (line: string) => void;
  /** How long a step seems to take. */
  stepMs?: number;
}

export interface SimulatedRun {
  /** One order, as the line a runner reads on its stdin. */
  order(line: string): void;
  /** Whoever started it is gone, as every runner must take the end of its stdin: it cancels. */
  inputEnded(): void;
  /** The exit code. */
  done: Promise<number>;
}

const SCHEMA = "flow-editor.simulated-run.v1";
/** The current engine, when none is asked for. */
const ENGINE = 2;
const MAX_STEPS = 500;

/** Desktop's exit codes: ended whatever the outcome, replay differences, not run or stopped. */
const EXIT = { ended: 0, differs: 1, stopped: 2 } as const;

/** Why a run stops early. */
class Stop extends Error {
  readonly status: string;
  constructor(status: string, message = "") {
    super(message);
    this.status = status;
  }
}

/** What a step did: what `steps.<id>` reads in a condition. */
interface Did {
  outcome: string;
  output: unknown;
}

const NESTED: Record<string, string> = {
  "repos.find": "PROJECT.REPOS.FOUND",
  "repos.record": "PROJECT.REPOS.RECORDED",
};

/** Conditions of the one shape the samples use: `steps.<id>.<path> <op> <value>`. */
function holds(text: string, did: ReadonlyMap<string, Did>): boolean {
  const m = /^\s*steps\.([\w-]+)\.([\w.]+)\s*(==|!=|>=|<=|>|<)\s*(?:'([^']*)'|(-?[\d.]+))\s*$/.exec(
    text,
  );
  if (!m) return false;
  let value: unknown = did.get(m[1] as string);
  for (const part of (m[2] as string).split(".")) value = asObject(value)?.[part];
  const want = m[4] ?? Number(m[5]);
  if (m[3] === "==") return value === want;
  if (m[3] === "!=") return value !== want;
  if (typeof value !== "number" || typeof want !== "number") return false;
  return m[3] === ">"
    ? value > want
    : m[3] === "<"
      ? value < want
      : m[3] === ">="
        ? value >= want
        : value <= want;
}

/** The results given for steps, or why they cannot be used. */
function readResults(
  text: string | undefined,
  nodes: ReadonlyMap<string, FlowNode>,
): Map<string, Did> | string {
  const results = new Map<string, Did>();
  if (text === undefined) return results;
  const file = asObject(parsed(text));
  if (!file) return "the results are not a JSON object";
  const { catalog } = desktopContract([]);
  for (const [id, of] of Object.entries(file)) {
    const n = nodes.get(id);
    const result = asObject(of);
    const outcome = asText(result?.outcome);
    if (outcome === undefined) return `the result of ${id} has no outcome`;
    if (n && n.kind !== "gate" && n.kind !== "action" && n.kind !== "call") {
      return `${id} is a ${n.kind}, which has no result of its own`;
    }
    const can =
      n?.kind === "gate"
        ? ["approved", "rejected"]
        : catalog.actions.find((a) => a.id === n?.action)?.outcomes;
    if (can && !can.includes(outcome)) return `${id} cannot end with "${outcome}"`;
    results.set(id, { outcome, output: result?.output ?? {} });
  }
  return results;
}

export function simulateRun(opts: SimulatedOptions): SimulatedRun {
  const queue: Record<string, unknown>[] = [];
  let aborted = false;
  let wake: () => void = () => {};
  const abort = () => {
    aborted = true;
    wake();
  };
  const sim: SimulatedRun = {
    order(line) {
      const order = asObject(parsed(line));
      if (order?.control === "abort") abort();
      else if (order) queue.push(order);
      wake();
    },
    inputEnded: abort,
    // Started in a moment, so that the caller has this handle when the first line comes.
    done: Promise.resolve().then(async () => {
      if (opts.against === undefined) return walk(opts.definition);
      const a = await walk(opts.definition, "a");
      return Math.max(a, aborted ? a : await walk(opts.against, "b"));
    }),
  };

  async function walk(definition: string, run?: "a" | "b"): Promise<number> {
    const lines: string[] = [];
    let head: Record<string, unknown> = run ? { run } : {};
    const emit = (type: string, rest: Record<string, unknown> = {}) => {
      const line = JSON.stringify({ schema: SCHEMA, simulated: true, ...head, type, ...rest });
      lines.push(line);
      opts.emit(line);
    };
    try {
      return await steps(definition, emit, lines, (h) => {
        head = { ...head, ...h };
      });
    } catch (e) {
      // Whatever a definition does to it, a run ends and says how.
      const stop = e instanceof Stop;
      const message = e instanceof Error ? e.message : String(e);
      emit("run.finished", {
        status: stop ? e.status : "failed",
        ...(message
          ? { message: stop ? message : `the flow cannot be acted out: ${message}` }
          : {}),
      });
      return EXIT.stopped;
    }
  }

  /** Runs one definition's steps; the exit code. */
  async function steps(
    definition: string,
    emit: (type: string, rest?: Record<string, unknown>) => void,
    lines: readonly string[],
    about: (head: Record<string, unknown>) => void,
  ): Promise<number> {
    const { doc } = desktopAdapter.parse(definition);
    const engine = opts.engine ?? ENGINE;
    const graph = doc ? desktopAdapter.toGraph(doc, desktopContract([]).catalog) : null;
    about({
      ...(graph?.id ? { flowId: graph.id } : {}),
      ...(graph?.version ? { flowVersion: graph.version } : {}),
      engine,
    });
    const refuse = (errorCode: string, message: string) => {
      emit("run.finished", { status: "refused", errorCode, message });
      return EXIT.stopped;
    };
    if (!doc || !graph?.entry) {
      emit("engine.event", {
        event: {
          type: "SHARED_FLOW.DEFINITION.DISABLED",
          flowId: graph?.id ?? "",
          flowVersion: graph?.version ?? "",
          reason: "the definition has no steps that can be read",
        },
      });
      return refuse("WORKFLOW.SHARED_FLOW.DISABLED", "the definition does not load");
    }
    const needs = /^>=\s*(\d+)$/.exec(graph.requires?.engine ?? "")?.[1];
    if (needs !== undefined && Number(needs) > engine) {
      return refuse(
        "WORKFLOW.SHARED_FLOW.DISABLED",
        `the flow needs engine >=${needs}, and this is engine ${engine}`,
      );
    }
    let recorded: RunState | null = null;
    if (opts.mode === "replay") {
      recorded = reduceRun(startRun("desktop"), parseStream("desktop", opts.recording ?? ""));
      if (!recorded.stages.length) {
        return refuse("SIMULATED.RECORDING", "the recording has no run in it");
      }
    }

    const { catalog } = desktopContract([]);
    const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
    const outcomesOf = (n: FlowNode) => catalog.actions.find((a) => a.id === n.action)?.outcomes;
    const results = readResults(opts.results, nodes);
    if (typeof results === "string") return refuse("SIMULATED.RESULTS", results);
    const unused = new Set(results.keys());
    const routes = (id: string) => graph.edges.filter((e) => e.from === id);
    const stages = (Array.isArray(doc.stages) ? doc.stages : []).map((s) => asObject(s) ?? {});
    const until = (id: string) =>
      conditions(stages.find((s) => s.stage_id === id) ?? {})[0]?.text ?? "";
    const did = new Map<string, Did>();
    const visits = new Map<string, number>();
    const rounds = new Map<string, number>();
    let breakpoints = new Set<unknown>(opts.breakpoints);
    let pauseNext = opts.step ?? false;
    let count = 0;
    let last = "finished";

    /** Takes the orders in turn; `paused`, until one ends the pause. */
    const obey = async (paused: boolean) => {
      for (;;) {
        if (aborted) throw new Stop("aborted");
        const order = queue.shift();
        if (order === undefined) {
          if (!paused) return;
          await new Promise<void>((r) => {
            wake = r;
          });
          continue;
        }
        const name = order.control;
        if (name === "breakpoints") {
          breakpoints = new Set(Array.isArray(order.stageIds) ? order.stageIds : []);
        } else if (name === "pause") pauseNext = true;
        else if ((name === "resume" || name === "step") && paused) {
          pauseNext = name === "step";
          return;
        }
      }
    };
    const take = async () => {
      if (!opts.stepMs) return;
      await new Promise<void>((r) => {
        const t = setTimeout(r, opts.stepMs);
        wake = () => {
          if (!aborted) return;
          clearTimeout(t);
          r();
        };
      });
      if (aborted) throw new Stop("aborted");
    };

    /** The step's made-up (or recorded) outcome and output, and the route it takes. */
    const act = (
      n: FlowNode,
      occurrence: number,
      given: Did | undefined,
    ): Did & { to: string; recorded?: boolean } => {
      const out = routes(n.id);
      const to = (e: FlowEdge | undefined) => e?.to ?? END;
      const by = (kind: FlowEdge["kind"], label?: string) =>
        out.find((e) => e.kind === kind && (label === undefined || e.label === label));
      const before = recorded?.stages.find(
        (s) => s.stage === n.id && s.occurrence === occurrence && s.outcome !== undefined,
      );
      switch (n.kind) {
        case "branch": {
          const cases = out.filter((e) => e.kind === "case");
          const i = cases.findIndex((e) => holds(e.label ?? "", did));
          return {
            outcome: i < 0 ? "else" : `case ${i + 1}`,
            output: {},
            to: to(i < 0 ? by("else") : cases[i]),
          };
        }
        case "loop": {
          const round = rounds.get(n.id) ?? 0;
          const over = round >= (n.maxIterations ?? 1) || (round > 0 && holds(until(n.id), did));
          rounds.set(n.id, over ? 0 : round + 1);
          return {
            outcome: over ? "done" : "again",
            output: { iterations: round },
            to: to(by(over ? "next" : "body")),
          };
        }
        case "gate": {
          const outcome = given?.outcome ?? before?.outcome ?? "approved";
          return {
            outcome,
            output: given?.output ?? before?.outputs ?? {},
            to: to(by(outcome === "rejected" ? "rejected" : "approved")),
            recorded: !!before,
          };
        }
        case "outcome":
          return { outcome: n.outcome ?? "finished", output: {}, to: END };
        case "parallel":
          return { outcome: "started", output: {}, to: n.join ?? END };
        case "join":
          return { outcome: "joined", output: {}, to: to(by("next")) };
        case "wait": {
          const outcome = before?.outcome ?? "elapsed";
          return {
            outcome,
            output: {},
            to: to((outcome === "timeout" ? by("timeout") : undefined) ?? by("next")),
            recorded: !!before,
          };
        }
        default: {
          const can = (outcomesOf(n) ?? []).filter(
            (o) => o !== "failed" && o !== "limited" && o !== "skipped",
          );
          // A step that runs again ends the next way it can, so a loop comes to its end.
          const outcome =
            given?.outcome ??
            before?.outcome ??
            can[Math.min(occurrence, can.length) - 1] ??
            "finished";
          const output =
            given?.output ?? (before ? before.outputs : n.kind === "call" ? {} : { count: 3 });
          return {
            outcome,
            output,
            to: to(by("on", outcome) ?? by("next")),
            recorded: !!before,
          };
        }
      }
    };

    /** Runs from a step until the flow ends, or until `stop`, the join of a parallel. */
    const go = async (from: string, stop?: string): Promise<boolean> => {
      let id = from;
      while (id !== END && id !== stop) {
        const n = nodes.get(id);
        if (!n) throw new Stop("failed", `the flow goes to ${id}, which is not a step`);
        if (++count > MAX_STEPS) throw new Stop("failed", `more than ${MAX_STEPS} steps`);
        const occurrence = (visits.get(id) ?? 0) + 1;
        visits.set(id, occurrence);
        const step = { stageId: id, kind: n.kind, ...(n.action ? { action: n.action } : {}) };
        emit("stage.started", {
          ...step,
          occurrence,
          inputs: n.kind === "call" ? { flow: n.callee, ...n.params } : (n.params ?? {}),
        });
        await obey(false);
        if (pauseNext || breakpoints.has(id)) {
          const reason = breakpoints.has(id) ? "breakpoint" : "step";
          pauseNext = false;
          emit("stage.paused", { stageId: id, reason });
          await obey(true);
        }
        await take();
        const given = results.get(id);
        unused.delete(id);
        // Nobody says what a called flow, or an action the catalog does not know, reports.
        if (!given && !recorded && (n.kind === "call" || (n.kind === "action" && !outcomesOf(n)))) {
          emit("stub.undeclared", { stageId: id });
        }
        const r = act(n, occurrence, given);
        did.set(id, { outcome: r.outcome, output: r.output });
        if (n.kind === "action" && NESTED[n.action ?? ""]) {
          emit("engine.event", {
            event: {
              type: NESTED[n.action ?? ""],
              flowId: graph.id,
              flowVersion: graph.version,
              projectId: "simulated",
              project_id: "simulated",
            },
          });
        }
        emit("stage.finished", {
          ...step,
          occurrence,
          outputs: r.output,
          outcome: r.outcome,
          ...(given
            ? { source: "scripted" }
            : recorded
              ? { source: r.recorded ? "recorded" : "simulated" }
              : {}),
        });
        last = r.outcome;
        if (n.kind === "outcome") return true;
        if (n.kind === "parallel") {
          for (const e of routes(id)) if (await go(e.to, n.join)) return true;
        }
        id = r.to;
      }
      return false;
    };

    emit("run.started", { mode: opts.mode, title: graph.title });
    await go(graph.entry);
    emit("run.finished", {
      status: "finished",
      outcome: last,
      ...(unused.size ? { unusedStandIns: [...unused] } : {}),
    });
    if (!recorded) return EXIT.ended;
    const now = reduceRun(startRun("desktop"), parseStream("desktop", lines.join("\n")));
    const { differences, unknown } = compareRuns(recorded, now, { recording: true });
    emit("replay.summary", { differences, unknown });
    return differences ? EXIT.differs : EXIT.ended;
  }

  return sim;
}
