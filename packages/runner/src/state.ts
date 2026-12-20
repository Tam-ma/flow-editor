import type { SourceId } from "@flow-editor/core";
import { exitMeaning, isAbortedExit, type OrderName } from "./control.ts";
import {
  asLabel,
  asObject,
  asText,
  occurrenceOf,
  type ReadLine,
  type RunEvent,
  stageOf,
} from "./events.ts";

/** What can happen in a run: what the runner wrote, what it was told, and its end. */
export type RunEntry =
  | ReadLine
  /** Something the runner wrote beside its events. */
  | { kind: "stderr"; text: string }
  /** An order it was sent, as the line that was sent. */
  | { kind: "sent"; line: string }
  /** Something the editor has to say about the run. */
  | { kind: "note"; text: string }
  /** The runner ended; no code when it was killed. */
  | { kind: "exit"; code: number | null };

/** `n` is its place in the whole run, which the log may keep only the end of. */
export type LogEntry = RunEntry & { n: number };

export type StageStatus =
  | "running"
  | "paused"
  /** It asked a person, and has no answer yet. */
  | "waiting"
  | "finished"
  /** The run ended while it ran. */
  | "stopped"
  /** The run was aborted while it was paused at this stage. */
  | "not-run";

export interface StageRun {
  /** The run it is in: the runner's id for it, or the flow's id when it gives none. */
  runId: string;
  flowId: string;
  stage: string;
  action?: string;
  /** Which pass of the stage in its run, from 1. */
  occurrence: number;
  status: StageStatus;
  inputs?: unknown;
  outputs?: unknown;
  outcome?: string;
  /** Where the outcome came from, when the runner says. */
  from?: string;
  /** Its result is not declared, so its made-up one says next to nothing. */
  undeclared?: boolean;
  /** The question it asked a person, and the answer. */
  wait?: { asked: unknown; choice?: string; answer?: string; from?: string };
}

export type RunStatus =
  | "starting"
  | "running"
  | "paused"
  | "finished"
  | "aborted"
  /** The runner would not run the flow. */
  | "refused"
  /** It ended before the flow did. */
  | "failed";

/** A difference the runner itself reports in a replay. */
export interface Reported {
  /** Null for the whole run. */
  stage: string | null;
  /** Null when the runner does not say which pass. */
  occurrence: number | null;
  what: string;
}

export interface RunState {
  source: SourceId;
  status: RunStatus;
  simulated: boolean;
  /** The first run the runner started: the others are flows it calls. */
  runId?: string;
  flowId?: string;
  flowVersion?: string;
  engine?: string;
  stages: StageRun[];
  /** Where it is paused, once the runner has confirmed it. */
  paused: { flowId: string; stage: string; reason?: string } | null;
  /** A pause was asked for and has not come yet. */
  pausing: boolean;
  aborting: boolean;
  outcome?: string;
  /** Why it was refused, failed or ended early. */
  why?: string;
  reported: Reported[];
  /** The steps whose result is not declared. */
  undeclared: string[];
  /** The stand-in results nothing asked for. */
  unused: string[];
  /** What a replay says about the recording it was given. */
  recording?: { complete: boolean; unsure: string[] };
  /** The newest entries, oldest first. */
  log: LogEntry[];
  /** How many older entries the log no longer has. */
  dropped: number;
  /** How many lines were no events. */
  malformed: number;
}

/** The most log entries kept. */
export const LOG_LIMIT = 5000;
/** The most stages kept; a run that passes more keeps the newest. */
export const STAGE_LIMIT = 5000;

export const startRun = (source: SourceId): RunState => ({
  source,
  status: "starting",
  simulated: false,
  stages: [],
  paused: null,
  pausing: false,
  aborting: false,
  reported: [],
  undeclared: [],
  unused: [],
  log: [],
  dropped: 0,
  malformed: 0,
});

export const isOver = (s: RunState): boolean =>
  s.status !== "starting" && s.status !== "running" && s.status !== "paused";

/** Whether a stage has not ended. */
const isOpen = (s: StageRun) =>
  s.status === "running" || s.status === "paused" || s.status === "waiting";

/**
 * The orders that may be sent now, of those the runner has. A runner keeps each order and
 * carries it out in turn, and a `resume` or `step` ends one pause, also one still to come: so
 * they may be sent only at a pause the runner confirmed, and once.
 */
export function orders(s: RunState, has: readonly OrderName[]): Set<OrderName> {
  const may = new Set<OrderName>();
  if (isOver(s) || s.aborting) return may;
  if (s.status === "paused") may.add("resume").add("step");
  else if (!s.pausing) may.add("pause");
  may.add("abort").add("breakpoints");
  return new Set(has.filter((o) => may.has(o)));
}

const ENDS: Record<string, RunStatus> = {
  finished: "finished",
  completed: "finished",
  ok: "finished",
  aborted: "aborted",
  cancelled: "aborted",
  refused: "refused",
  needs_newer_cell: "refused",
  not_a_root: "refused",
};

/** The state after more has happened. The state given is not changed. */
export function reduceRun(before: RunState, entries: readonly RunEntry[]): RunState {
  if (!entries.length) return before;
  const s: RunState = {
    ...before,
    stages: before.stages.slice(),
    reported: before.reported.slice(),
    log: before.log.slice(),
  };
  let n = before.dropped + before.log.length;
  for (const entry of entries) {
    s.log.push({ ...entry, n: n++ });
    apply(s, entry);
  }
  if (s.log.length > LOG_LIMIT) {
    s.dropped += s.log.length - LOG_LIMIT;
    s.log = s.log.slice(-LOG_LIMIT);
  }
  if (s.stages.length > STAGE_LIMIT) s.stages = s.stages.slice(-STAGE_LIMIT);
  return s;
}

function apply(s: RunState, entry: RunEntry): void {
  switch (entry.kind) {
    case "bad":
      s.malformed++;
      return;
    case "event":
      applyEvent(s, entry.event);
      return;
    case "sent":
      applyOrder(s, entry.line.split(" ", 1)[0] as OrderName);
      return;
    case "exit":
      if (isOver(s)) return;
      if (s.aborting || isAbortedExit(s.source, entry.code)) end(s, "aborted");
      else end(s, "failed", `the runner ${exitMeaning(s.source, entry.code)} before the run did`);
      return;
  }
}

function applyOrder(s: RunState, order: OrderName): void {
  if (order === "pause") s.pausing = true;
  else if (order === "abort") s.aborting = true;
  else if ((order === "resume" || order === "step") && s.status === "paused") {
    s.status = "running";
    s.paused = null;
    s.stages = s.stages.map((x) => (x.status === "paused" ? { ...x, status: "running" } : x));
  }
}

/** Ends the run; what had not ended did not. */
function end(s: RunState, status: RunStatus, why?: string): void {
  s.status = status;
  s.paused = null;
  s.pausing = false;
  if (why !== undefined) s.why = why;
  s.stages = s.stages.map((x) =>
    isOpen(x) ? { ...x, status: x.status === "paused" ? "not-run" : "stopped" } : x,
  );
}

const sideways = (e: RunEvent) => e.runId ?? e.flowId ?? "";

/** The pass of a stage an event is about: the one that is open, or the one it counts. */
function openPass(s: RunState, e: RunEvent): number {
  return s.stages.findLastIndex(
    (x) =>
      x.runId === (sideways(e) || (s.runId ?? "")) &&
      x.stage === e.stage &&
      isOpen(x) &&
      (e.occurrence === undefined || x.occurrence === e.occurrence),
  );
}

/** Changes the pass an event is about, or adds it when there is none. */
function put(s: RunState, e: RunEvent, change: Partial<StageRun>): void {
  const i = openPass(s, e);
  const old = s.stages[i];
  const stage = e.stage as string;
  const runId = sideways(e) || (s.runId ?? "");
  const next: StageRun = {
    ...(old ?? {
      runId,
      flowId: e.flowId ?? s.flowId ?? "",
      stage,
      occurrence:
        e.occurrence ?? 1 + s.stages.filter((x) => x.runId === runId && x.stage === stage).length,
      status: "running",
    }),
    ...(e.action !== undefined ? { action: e.action } : {}),
    ...("inputs" in e ? { inputs: e.inputs } : {}),
    ...change,
  };
  if (old) s.stages[i] = next;
  else s.stages.push(next);
}

function applyEvent(s: RunState, e: RunEvent): void {
  if (e.simulated) s.simulated = true;
  const runId = sideways(e);
  // Whether it is about the run itself, not one of a flow it calls.
  const root = !s.runId || !runId || runId === s.runId;
  if (!s.runId && runId && e.type !== "error") {
    s.runId = runId;
    if (e.flowId !== undefined) s.flowId = e.flowId;
    if (e.flowVersion !== undefined) s.flowVersion = e.flowVersion;
    if (e.engine !== undefined) s.engine = e.engine;
  }
  if (isOver(s) && !e.type.startsWith("replay.")) return;
  switch (e.type) {
    case "run.started":
      if (s.status === "starting") s.status = "running";
      return;
    case "stage.started": {
      if (s.status === "starting") s.status = "running";
      put(s, e, { status: "running" });
      return;
    }
    case "stage.paused":
      put(s, e, { status: "paused" });
      s.status = "paused";
      s.pausing = false;
      s.paused = {
        flowId: e.flowId ?? s.flowId ?? "",
        stage: e.stage as string,
        ...(e.reason !== undefined ? { reason: e.reason } : {}),
      };
      return;
    case "wait.started":
      put(s, e, { status: "waiting", wait: { asked: e.raw.wait } });
      return;
    case "wait.answered": {
      const asked = s.stages[openPass(s, e)]?.wait?.asked;
      const choice = asText(e.raw.choice);
      const answer = asText(e.raw.answer);
      put(s, e, {
        status: "running",
        wait: {
          asked,
          ...(choice !== undefined ? { choice } : {}),
          ...(answer !== undefined ? { answer } : {}),
          ...(e.from !== undefined ? { from: e.from } : {}),
        },
      });
      return;
    }
    case "stage.finished": {
      const paused = s.stages[openPass(s, e)]?.status === "paused";
      put(s, e, {
        status: e.outcome === "abort" ? (paused ? "not-run" : "stopped") : "finished",
        ...("outputs" in e ? { outputs: e.outputs } : {}),
        ...(e.outcome !== undefined ? { outcome: e.outcome } : {}),
        ...(e.from !== undefined ? { from: e.from } : {}),
      });
      if (paused) {
        s.status = "running";
        s.paused = null;
      }
      return;
    }
    case "run.finished":
      if (root) finish(s, e);
      return;
    case "error": {
      const needs = [
        asLabel(e.raw.needs_engine) ? `needs engine ${asLabel(e.raw.needs_engine)}` : "",
        asLabel(e.raw.needs_gateway) ? `needs gateway ${asLabel(e.raw.needs_gateway)}` : "",
      ].filter(Boolean);
      end(
        s,
        s.status === "starting" ? "refused" : "failed",
        [describe(e) || "the runner reports an error", ...needs].join(", "),
      );
      return;
    }
    case "stub.undeclared": {
      const stage = e.stage as string;
      if (!s.undeclared.includes(stage)) s.undeclared = [...s.undeclared, stage];
      const run = sideways(e) || (s.runId ?? "");
      const i = s.stages.findLastIndex((x) => x.stage === stage && x.runId === run);
      const old = s.stages[i];
      if (old) s.stages[i] = { ...old, undeclared: true };
      return;
    }
    case "replay.diff":
      s.reported.push({
        stage: e.stage === "run.finished" ? null : (e.stage ?? null),
        occurrence: e.occurrence ?? 1,
        what: asText(e.raw.kind) ?? "differs",
      });
      return;
    case "replay.difference": {
      const event = asObject(e.raw.event) ?? {};
      const name = asText(event.kind) ?? asText(event.type) ?? "an event";
      const stage = name === "stage.outcome" ? stageOf(s.source, event) : undefined;
      s.reported.push({
        stage: stage ?? null,
        occurrence: occurrenceOf(s.source, event) ?? null,
        what: `only in the ${asLabel(e.raw.only_in) ?? "other"} run: ${
          stage === undefined ? name : (asText(event.outcome) ?? name)
        }`,
      });
      return;
    }
    case "replay.finished": {
      const recorded = asObject(e.raw.recorded) ?? {};
      const unsure = Array.isArray(recorded.unsure) ? recorded.unsure : [];
      s.recording = {
        complete: recorded.complete !== false,
        unsure: unsure.flatMap((u) => stageOf(s.source, asObject(u) ?? {}) ?? []),
      };
      return;
    }
  }
}

/** An event's message and code. */
function describe(e: RunEvent): string {
  const message = asText(e.raw.message) ?? asText(e.raw.error);
  const code = asText(e.raw.errorCode) ?? asText(e.raw.code) ?? asText(e.raw.reason_code);
  return message && code ? `${message} (${code})` : (message ?? code ?? "");
}

function finish(s: RunState, e: RunEvent): void {
  if (e.outcome !== undefined) s.outcome = e.outcome;
  const unused = e.raw.unused_receipts ?? e.raw.unusedStandIns;
  if (Array.isArray(unused)) {
    s.unused = unused.map((u) => (typeof u === "string" ? u : JSON.stringify(u)));
  }
  const said = e.status ?? (e.outcome === "cancelled" ? "cancelled" : "finished");
  const status = ENDS[said] ?? "failed";
  const why = describe(e);
  if (status === "finished") end(s, status);
  else end(s, status, [said === "aborted" ? "" : said, why].filter(Boolean).join(": "));
}
