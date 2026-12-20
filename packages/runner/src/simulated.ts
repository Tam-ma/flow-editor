import { END, type FlowEdge, type FlowNode } from "@flow-editor/core";
import { conditions, desktopAdapter, desktopContract } from "@flow-editor/source-desktop";
import { compareRuns } from "./diff.ts";
import { asObject, parseStream } from "./events.ts";
import type { RunMode } from "./runner.ts";
import { readStandIns, type StandIn, type StandIns, standInFor } from "./standins.ts";
import { type RunState, reduceRun, startRun } from "./state.ts";

/**
 * A runner that only acts one out: it reads a Desktop definition, walks its steps and writes
 * the events a runner would, with made-up outputs. Nothing runs. It is for building and testing
 * the Run panel before Desktop's runner exists (tamma-desktop#963), and every line it writes
 * says `simulated`, so a run of it is never taken for a real one, also when it was recorded.
 */
export interface SimulatedOptions {
  mode: RunMode;
  /** The definition's text. */
  definition: string;
  engine?: number;
  breakpoints?: readonly string[];
  /** Pause before every stage. */
  step?: boolean;
  /** `replay`: the recorded run's text. */
  recording?: string;
  /** Stand-in results, as the file the editor saves ({@link standInsText}). */
  standIns?: string;
  /** Takes each line written, without its line end. */
  emit: (line: string) => void;
  /** How long a step seems to take. */
  stepMs?: number;
}

export interface SimulatedRun {
  /** One order, as the line a runner reads on its stdin. */
  order(line: string): void;
  /** Nothing more will be ordered: a pause would never end, so it aborts the run. */
  inputEnded(): void;
  /** The exit code. */
  done: Promise<number>;
}

const SCHEMA = "flow-editor.simulated-run.v1";
/** The current engine, when none is asked for. */
const ENGINE = 2;
const MAX_STEPS = 500;

/** The exit codes, as Brain's runner has them; Desktop's are not written down yet. */
const EXIT = { ok: 0, differs: 1, unreadable: 2, engine: 3, notFinished: 4 } as const;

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

/** A stand-in that a step of this flow could never report, and why; or null. */
function wrongStandIn(
  standIns: StandIns,
  flow: string,
  nodes: ReadonlyMap<string, FlowNode>,
): string | null {
  const { catalog } = desktopContract([]);
  for (const [key, of] of standIns) {
    const id = key.startsWith(`${flow}/`) ? key.slice(flow.length + 1) : key;
    const n = nodes.get(id);
    if (!n) continue;
    const asks = n.kind === "gate";
    if (!asks && n.kind !== "action" && n.kind !== "call") {
      return `${id} is a ${n.kind}, which has no result to stand in for`;
    }
    const can = catalog.actions.find((a) => a.id === n.action)?.outcomes;
    for (const s of "every" in of ? [of.every] : of.visits) {
      if (asks && (s.outcome ?? s.outputs) !== undefined) {
        return `${id} asks a person: give a choice`;
      }
      if (!asks && (s.choice ?? s.answer) !== undefined) return `${id} does not ask a person`;
      if (asks && s.choice !== undefined && !["approved", "rejected"].includes(s.choice)) {
        return `${id} cannot be answered with "${s.choice}"`;
      }
      if (can && s.outcome !== undefined && !can.includes(s.outcome)) {
        return `${id} cannot end with "${s.outcome}"`;
      }
    }
  }
  return null;
}

export function simulateRun(opts: SimulatedOptions): SimulatedRun {
  const queue: string[] = [];
  let aborted = false;
  let ended = false;
  let wake: () => void = () => {};
  const sim: SimulatedRun = {
    order(line) {
      const [name, ...rest] = line.trim().split(/\s+/);
      // An abort goes ahead of the orders before it.
      if (name === "abort") aborted = true;
      else queue.push([name, ...rest].join(" "));
      wake();
    },
    inputEnded() {
      ended = true;
      wake();
    },
    // Started in a moment, so that the caller has this handle when the first line comes.
    done: Promise.resolve().then(() => walk()),
  };

  const lines: string[] = [];
  let head: Record<string, unknown> = {};
  const emit = (type: string, rest: Record<string, unknown> = {}) => {
    const line = JSON.stringify({ schema: SCHEMA, simulated: true, ...head, type, ...rest });
    lines.push(line);
    opts.emit(line);
  };

  async function walk(): Promise<number> {
    const { doc } = desktopAdapter.parse(opts.definition);
    const engine = opts.engine ?? ENGINE;
    const graph = doc ? desktopAdapter.toGraph(doc, desktopContract([]).catalog) : null;
    head = {
      ...(graph?.id ? { flowId: graph.id } : {}),
      ...(graph?.version ? { flowVersion: graph.version } : {}),
      engine,
    };
    const refuse = (errorCode: string, message: string, code: number) => {
      emit("run.finished", { status: "refused", errorCode, message });
      return code;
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
      return refuse(
        "WORKFLOW.SHARED_FLOW.DISABLED",
        "the definition does not load",
        EXIT.unreadable,
      );
    }
    const needs = /^>=\s*(\d+)$/.exec(graph.requires?.engine ?? "")?.[1];
    if (needs !== undefined && Number(needs) > engine) {
      return refuse(
        "WORKFLOW.SHARED_FLOW.DISABLED",
        `the flow needs engine >=${needs}, and this is engine ${engine}`,
        EXIT.engine,
      );
    }
    let recorded: RunState | null = null;
    if (opts.mode === "replay") {
      recorded = reduceRun(startRun("desktop"), parseStream("desktop", opts.recording ?? ""));
      if (!recorded.stages.length) {
        return refuse("SIMULATED.RECORDING", "the recording has no run in it", EXIT.unreadable);
      }
    }

    const { catalog } = desktopContract([]);
    const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
    const outcomesOf = (n: FlowNode) => catalog.actions.find((a) => a.id === n.action)?.outcomes;
    let standIns: StandIns = new Map();
    if (opts.standIns !== undefined) {
      const read = readStandIns(opts.standIns);
      const wrong = "error" in read ? read.error : wrongStandIn(read.standIns, graph.id, nodes);
      if (wrong) return refuse("SIMULATED.STAND_INS", wrong, EXIT.unreadable);
      if ("standIns" in read) standIns = read.standIns;
    }
    const unused = new Set(standIns.keys());
    /** The stand-in for a visit to a step. One for this flow by name wins. */
    const standIn = (id: string, visit: number): StandIn | undefined => {
      const key = [`${graph.id}/${id}`, id].find((k) => standIns.has(k));
      if (key === undefined) return undefined;
      unused.delete(key);
      return standInFor(standIns.get(key), visit);
    };
    const routes = (id: string) => graph.edges.filter((e) => e.from === id);
    const steps = (Array.isArray(doc.stages) ? doc.stages : []) as unknown as Record<
      string,
      unknown
    >[];
    const until = (id: string) =>
      conditions(steps.find((s) => s.stage_id === id) ?? {})[0]?.text ?? "";
    const did = new Map<string, Did>();
    const visits = new Map<string, number>();
    const rounds = new Map<string, number>();
    let breakpoints = new Set(opts.breakpoints);
    let pauseNext = opts.step ?? false;
    let count = 0;
    let last = "finished";

    /** Takes the orders in turn; `paused`, until one ends the pause. */
    const obey = async (paused: boolean) => {
      for (;;) {
        if (aborted) throw new Stop("aborted");
        const line = queue.shift();
        if (line === undefined) {
          if (!paused) return;
          if (ended) throw new Stop("aborted");
          await new Promise<void>((r) => {
            wake = r;
          });
          continue;
        }
        const [name, ...rest] = line.split(" ");
        if (name === "breakpoints") breakpoints = new Set(rest);
        else if (name === "pause") pauseNext = true;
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
      given: StandIn | undefined,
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
          const outcome = given?.choice ?? before?.outcome ?? "approved";
          return {
            outcome,
            output: given?.answer === undefined ? {} : { answer: given.answer },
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
          const normal = before ? before.outputs : n.kind === "call" ? {} : { count: 3 };
          const output = given?.outputs
            ? Object.fromEntries(
                Object.entries({ ...asObject(normal), ...given.outputs }).filter(
                  ([, v]) => v !== null,
                ),
              )
            : normal;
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
        const about = { stage: id, kind: n.kind, ...(n.action ? { action: n.action } : {}) };
        emit("stage.started", {
          ...about,
          occurrence,
          inputs: n.kind === "call" ? { flow: n.callee, ...n.params } : (n.params ?? {}),
        });
        await obey(false);
        if (pauseNext || breakpoints.has(id)) {
          const reason = breakpoints.has(id) ? "breakpoint" : "step";
          pauseNext = false;
          emit("stage.paused", { stage: id, reason });
          await obey(true);
        }
        await take();
        const given = standIn(id, occurrence);
        // Nobody says what a called flow, or an action the catalog does not know, reports.
        if (!given && !recorded && (n.kind === "call" || (n.kind === "action" && !outcomesOf(n)))) {
          emit("stub.undeclared", { stage: id });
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
          ...about,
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
    try {
      await go(graph.entry);
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      emit("run.finished", { status: e.status, ...(e.message ? { message: e.message } : {}) });
      return EXIT.notFinished;
    }
    emit("run.finished", {
      status: "finished",
      outcome: last,
      ...(unused.size ? { unusedStandIns: [...unused] } : {}),
    });
    if (!recorded) return EXIT.ok;
    const now = reduceRun(startRun("desktop"), parseStream("desktop", lines.join("\n")));
    const { differences, unknown } = compareRuns(recorded, now, { recording: true });
    emit("replay.summary", { differences, unknown });
    return differences ? EXIT.differs : EXIT.ok;
  }

  return sim;
}
