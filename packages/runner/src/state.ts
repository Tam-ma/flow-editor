import type { SourceId } from "@flow-editor/core";
import { clientOf } from "./clients/index.ts";
import { exitMeaning, isAbortedExit, isCleanExit, type OrderName } from "./control.ts";
import { inFile, occurrenceOf, type ReadLine, type RunEvent, stageOf } from "./events.ts";
import type { RunMode } from "./runner.ts";
import { asLabel, asObject, asText } from "./values.ts";

/** What can happen in a run: what the runner wrote, what it was told, and its end. */
export type RunEntry =
  | ReadLine
  /** Something the runner wrote beside its events. */
  | { kind: "stderr"; text: string }
  /** An order on its way: nothing has changed yet. It is not logged. */
  | { kind: "order"; order: OrderName }
  /** The host wrote the order to the runner, as this line. */
  | { kind: "sent"; order: OrderName; line: string }
  /** The order was not written, so nothing changed. */
  | { kind: "unsent"; order: OrderName; why: string }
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
  /** The engine's last event in its run before it ended, by the engine's own count. */
  seq?: number;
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
  /** Something other than an order ended the runner before the run started. */
  | "stopped"
  /** It ended before the flow did. */
  | "failed";

/** A difference the runner itself reports in a replay. */
export interface Reported {
  /** Null for the whole run. */
  stage: string | null;
  /** Null when the runner does not say which pass. */
  occurrence: number | null;
  what: string;
  /** The only run that has it, when the runner says. */
  only?: "a" | "b";
  /** Where it is in that run: in which of its runs, from 0, and after which engine event. */
  run?: number;
  seq?: number;
  /** The outcome of the stage that only that run has. */
  outcome?: string;
}

export interface RunState {
  source: SourceId;
  /** Unknown for a recording. */
  mode?: RunMode;
  /** How the flow is doing. Its end is not the runner's: see `exit`. */
  status: RunStatus;
  /** The runner itself said how the run ended. */
  told: boolean;
  /** It ended in an error, the runner's or the run's: what it did is no result. */
  broken: boolean;
  /** A recording that says where the run went, and not how its steps ended. */
  routeOnly?: boolean;
  /** How the runner's process ended; null while it has not, or for a recording. */
  exit: { code: number | null } | null;
  simulated: boolean;
  /** The first run the runner started: the others are flows it calls. */
  runId?: string;
  /** The runner's ids of them all, in the order they started. */
  runIds: string[];
  flowId?: string;
  flowVersion?: string;
  /** The runner's label of the file the flow is in, when its lines name the flow alone. */
  file?: string;
  engine?: string;
  stages: StageRun[];
  /** How many older stages are no longer kept. */
  droppedStages: number;
  /** Where it is paused, once the runner has confirmed it. */
  paused: { flowId: string; stage: string; reason?: string } | null;
  /** How many pauses there were. */
  pauses: number;
  /** The order on its way to the runner, and the pause it was given at. */
  ordering: { type: OrderName; pause: number } | null;
  /** A pause was asked for and has not come yet. */
  pausing: boolean;
  aborting: boolean;
  /** The runner said that an order stopped it, at a stage that then did not run. */
  cut: boolean;
  outcome?: string;
  /** Why it was refused, failed or ended early. */
  why?: string;
  reported: Reported[];
  /** The steps whose result is not declared. */
  undeclared: string[];
  /** The stand-in results nothing asked for. */
  unused: string[];
  /** What a replay says about the recording it was given. */
  recording?: { complete: boolean; unsure: { stage: string; seq?: number }[] };
  /** The newest entries, oldest first. */
  log: LogEntry[];
  /** How many older entries the log no longer has. */
  dropped: number;
  /** How many lines were no events. */
  malformed: number;
  /** Where each stage's passes are, so that an event finds its own in a long run. */
  places: {
    /** The passes that have not ended, by run and stage: their places in the whole run. */
    open: ReadonlyMap<string, readonly number[]>;
    /** The newest pass of each stage, and how many there were. */
    latest: ReadonlyMap<string, { at: number; passes: number }>;
    /** The engine's newest event in each run, by its own count. */
    seq: ReadonlyMap<string, number>;
  };
}

/** The most log entries kept. */
export const LOG_LIMIT = 5000;
/** The most stages kept; a run that passes more keeps the newest. */
export const STAGE_LIMIT = 20_000;

export const startRun = (source: SourceId, mode?: RunMode): RunState => ({
  source,
  ...(mode === undefined ? {} : { mode }),
  status: "starting",
  told: false,
  broken: false,
  runIds: [],
  exit: null,
  simulated: false,
  stages: [],
  droppedStages: 0,
  paused: null,
  pauses: 0,
  ordering: null,
  pausing: false,
  aborting: false,
  cut: false,
  reported: [],
  undeclared: [],
  unused: [],
  log: [],
  dropped: 0,
  malformed: 0,
  places: { open: new Map(), latest: new Map(), seq: new Map() },
});

/** Whether the flow has ended. Its runner may still be there: {@link hasExited}. */
export const isOver = (s: RunState): boolean =>
  s.status !== "starting" && s.status !== "running" && s.status !== "paused";

/** Whether the runner's process has ended. */
export const hasExited = (s: RunState): boolean => s.exit !== null;

/** Whether a stage has not ended. */
const isOpen = (s: StageRun) =>
  s.status === "running" || s.status === "paused" || s.status === "waiting";

/**
 * The orders that may be sent now, of those the runner has. A runner keeps each order and
 * carries it out in turn, and a `resume` or `step` ends one pause, also one still to come: so
 * they may be sent only at a pause the runner confirmed, and once. An abort may be sent for as
 * long as the runner is there: it may hang after the flow has ended.
 */
export function orders(s: RunState, has: readonly OrderName[]): Set<OrderName> {
  const may = new Set<OrderName>();
  if (hasExited(s) || s.aborting) return may;
  may.add("abort");
  if (!isOver(s)) {
    may.add("breakpoints");
    if (s.ordering) {
      // One at a time: what it changes is not known yet.
    } else if (s.status === "paused") may.add("resume").add("step");
    else if (!s.pausing) may.add("pause");
  }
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

/** A state being changed: what {@link reduceRun} copied is its own. */
interface Draft extends RunState {
  places: {
    open: Map<string, number[]>;
    latest: Map<string, { at: number; passes: number }>;
    seq: Map<string, number>;
  };
}

/** The state after more has happened. The state given is not changed. */
export function reduceRun(before: RunState, entries: readonly RunEntry[]): RunState {
  if (!entries.length) return before;
  const s: Draft = {
    ...before,
    stages: before.stages.slice(),
    reported: before.reported.slice(),
    runIds: before.runIds.slice(),
    log: before.log.slice(),
    places: {
      open: new Map([...before.places.open].map(([k, at]) => [k, at.slice()])),
      latest: new Map(before.places.latest),
      seq: new Map(before.places.seq),
    },
  };
  let n = before.dropped + before.log.length;
  for (const entry of entries) {
    if (entry.kind !== "order") s.log.push({ ...entry, n: n++ });
    apply(s, entry);
  }
  if (s.log.length > LOG_LIMIT) {
    s.dropped += s.log.length - LOG_LIMIT;
    s.log = s.log.slice(-LOG_LIMIT);
  }
  if (s.stages.length > STAGE_LIMIT) {
    s.droppedStages += s.stages.length - STAGE_LIMIT;
    s.stages = s.stages.slice(-STAGE_LIMIT);
  }
  return s;
}

function apply(s: Draft, entry: RunEntry): void {
  switch (entry.kind) {
    case "bad":
      s.malformed++;
      return;
    case "event":
      s.file ??= entry.event.packVersion;
      applyEvent(s, inFile(s.source, entry.event, s.file));
      return;
    case "order":
      if (entry.order === "abort") s.aborting = true;
      else if (entry.order !== "breakpoints") {
        s.ordering = { type: entry.order, pause: s.pauses };
      }
      return;
    case "unsent":
      if (entry.order === "abort") s.aborting = false;
      else if (s.ordering?.type === entry.order) s.ordering = null;
      return;
    case "sent":
      applySent(s, entry.order);
      return;
    case "exit":
      applyExit(s, entry.code);
      return;
  }
}

/**
 * The runner has the order. It may have acted on it before the host said so: an order given at a
 * pause that is over by now changes nothing.
 */
function applySent(s: Draft, order: OrderName): void {
  if (order === "abort") {
    s.aborting = true;
    return;
  }
  if (order === "breakpoints") return;
  const given = s.ordering?.type === order ? s.ordering.pause : s.pauses;
  s.ordering = null;
  if (given !== s.pauses || isOver(s)) return;
  if (order === "pause") {
    if (s.status !== "paused") s.pausing = true;
  } else if (s.status === "paused") {
    s.status = "running";
    s.paused = null;
    for (const at of [...s.places.open.values()].flat()) {
      const x = s.stages[at - s.droppedStages];
      if (x?.status === "paused") s.stages[at - s.droppedStages] = { ...x, status: "running" };
    }
  }
}

function applyExit(s: Draft, code: number | null): void {
  s.exit = { code };
  s.ordering = null;
  if (!isOver(s)) {
    if (!s.aborting && s.status === "starting" && isAbortedExit(s.source, code)) {
      // Something else ended it: its input ended, or it was told to by another.
      end(s, "stopped", "the runner was stopped before the run started");
    } else if (s.aborting || isAbortedExit(s.source, code)) end(s, "aborted");
    else {
      s.broken = true;
      end(s, "failed", `the runner ${exitMeaning(s.source, code)} before the run did`);
    }
    return;
  }
  if (s.status !== "finished" || isCleanExit(code, s.mode)) return;
  if (isAbortedExit(s.source, code)) {
    s.status = "aborted";
    return;
  }
  if (code === null && s.aborting) {
    s.why = "the runner did not end by itself after the run, and was stopped";
    return;
  }
  s.status = "failed";
  s.broken = true;
  s.why = `the flow ended${s.outcome ? ` ${s.outcome}` : ""}, and then the runner ${
    (code !== null && exitMeaning(s.source, code)) || "was stopped"
  }${code === null ? "" : ` (code ${code})`}`;
}

/** Ends the run; what had not ended did not. */
function end(s: Draft, status: RunStatus, why?: string): void {
  s.status = status;
  s.paused = null;
  s.pausing = false;
  if (why !== undefined) s.why = why;
  s.stages = s.stages.map((x) =>
    isOpen(x) ? { ...x, status: x.status === "paused" ? "not-run" : "stopped" } : x,
  );
  s.places.open.clear();
}

const sideways = (e: RunEvent) => e.runId ?? e.flowId ?? "";

/** The run and stage an event is about, as one key. */
const placeOf = (s: RunState, e: RunEvent) =>
  JSON.stringify([sideways(e) || (s.runId ?? ""), e.stage]);

/** The place of the pass an event is about, when there is one that it can be about. */
function passOf(s: Draft, e: RunEvent): number | undefined {
  const key = placeOf(s, e);
  const open = s.places.open.get(key) ?? [];
  const counted = (at: number) => s.stages[at - s.droppedStages]?.occurrence;
  if (e.occurrence === undefined) return open.at(-1);
  const at = open.findLast((x) => counted(x) === e.occurrence);
  if (at !== undefined) return at;
  // The runner counts its passes, so this is the one that ended, not another.
  const last = s.places.latest.get(key)?.at;
  return last !== undefined && counted(last) === e.occurrence ? last : undefined;
}

/** Changes the pass at `at`, or adds one when there is none. One no longer kept stays so. */
function put(s: Draft, e: RunEvent, at: number | undefined, change: Partial<StageRun>): void {
  const key = placeOf(s, e);
  const old = at === undefined ? undefined : s.stages[at - s.droppedStages];
  const latest = s.places.latest.get(key);
  const passes = Math.max((latest?.passes ?? 0) + 1, e.occurrence ?? 1);
  const next: StageRun = {
    ...(old ?? {
      runId: sideways(e) || (s.runId ?? ""),
      flowId: e.flowId ?? s.flowId ?? "",
      stage: e.stage as string,
      occurrence: e.occurrence ?? passes,
      status: "running",
    }),
    ...(e.action !== undefined ? { action: e.action } : {}),
    ...("inputs" in e ? { inputs: e.inputs } : {}),
    ...change,
  };
  const place = at ?? s.droppedStages + s.stages.length;
  if (old) s.stages[place - s.droppedStages] = next;
  else if (at === undefined) {
    s.stages.push(next);
    s.places.latest.set(key, { at: place, passes });
  }
  const open = (s.places.open.get(key) ?? []).filter((x) => x !== place);
  if (isOpen(next)) open.push(place);
  if (open.length) s.places.open.set(key, open);
  else s.places.open.delete(key);
}

/** The events that say which flow the run is of. */
const IDENTIFIES = new Set([
  "run.started",
  "run.finished",
  "stage.started",
  "stage.paused",
  "stage.finished",
]);

function applyEvent(s: Draft, e: RunEvent): void {
  if (e.simulated) s.simulated = true;
  const runId = sideways(e);
  if (!s.runId && runId && e.parentRunId === undefined && IDENTIFIES.has(e.type)) {
    s.runId = runId;
    if (e.flowId !== undefined) s.flowId = e.flowId;
    if (e.flowVersion !== undefined) s.flowVersion = e.flowVersion;
    if (e.engine !== undefined) s.engine = e.engine;
  }
  // Whether it is about the run itself, not one of a flow it calls.
  const root = e.parentRunId === undefined && (!s.runId || !runId || runId === s.runId);
  // A runner may end the flow first and then say what went wrong.
  const late = e.type.startsWith("replay.") || (e.type === "error" && s.status === "finished");
  if (isOver(s) && !late) return;
  switch (e.type) {
    case "run.started":
      if (s.status === "starting") s.status = "running";
      if (e.runId !== undefined) s.runIds.push(e.runId);
      return;
    case "engine.event": {
      const seq = asObject(e.raw.event)?.seq;
      if (typeof seq === "number") s.places.seq.set(runId, seq);
      return;
    }
    case "stage.started":
      if (s.status === "starting") s.status = "running";
      put(s, e, passOf(s, e), { status: "running" });
      return;
    case "stage.paused":
      put(s, e, passOf(s, e), { status: "paused" });
      s.status = "paused";
      s.pausing = false;
      s.pauses++;
      s.paused = {
        flowId: e.flowId ?? s.flowId ?? "",
        stage: e.stage as string,
        ...(e.reason !== undefined ? { reason: e.reason } : {}),
      };
      return;
    case "wait.started": {
      // A step may ask once it has its result: the question belongs to that visit.
      const at = passOf(s, e) ?? latestOf(s, e);
      put(s, e, at, { status: "waiting", wait: { asked: e.raw.wait } });
      return;
    }
    case "wait.answered": {
      const at = passOf(s, e) ?? latestOf(s, e);
      const old = at === undefined ? undefined : s.stages[at - s.droppedStages];
      const choice = asText(e.raw.choice);
      const answer = asText(e.raw.answer);
      put(s, e, at, {
        status: old?.outcome === undefined ? "running" : "finished",
        wait: {
          asked: old?.wait?.asked,
          ...(choice !== undefined ? { choice } : {}),
          ...(answer !== undefined ? { answer } : {}),
          ...(e.from !== undefined ? { from: e.from } : {}),
        },
      });
      return;
    }
    case "stage.finished": {
      const at = passOf(s, e);
      const paused = at !== undefined && s.stages[at - s.droppedStages]?.status === "paused";
      const before = !!clientOf(s.source).abortsBefore;
      const seq = s.places.seq.get(runId);
      put(s, e, at, {
        status: e.outcome !== "abort" ? "finished" : paused || before ? "not-run" : "stopped",
        ...(seq !== undefined ? { seq } : {}),
        ...("outputs" in e ? { outputs: e.outputs } : {}),
        ...(e.outcome !== undefined ? { outcome: e.outcome } : {}),
        ...(e.from !== undefined ? { from: e.from } : {}),
      });
      if (before && e.outcome === "abort" && e.from === "control") s.cut = true;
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
      s.told = true;
      s.broken = true;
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
      const i = (latestOf(s, e) ?? -1) - s.droppedStages;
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
      const [from, to] = [asText(event.from_stage), asText(event.to_stage)];
      const only = asLabel(e.raw.only_in);
      const outcome = stage === undefined ? undefined : asText(event.outcome);
      const { run, seq } = e.raw;
      s.reported.push({
        stage: stage ?? null,
        occurrence: occurrenceOf(s.source, event) ?? null,
        what: `only in the ${only ?? "other"} run: ${
          stage !== undefined
            ? (outcome ?? name)
            : from !== undefined && to !== undefined
              ? `${from} → ${to}`
              : name
        }`,
        ...(only === "recorded" ? { only: "a" } : only === "replayed" ? { only: "b" } : {}),
        ...(typeof run === "number" ? { run } : {}),
        ...(typeof seq === "number" ? { seq } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
      });
      return;
    }
    case "replay.finished": {
      const recorded = asObject(e.raw.recorded) ?? {};
      const unsure = Array.isArray(recorded.unsure) ? recorded.unsure : [];
      s.recording = {
        complete: recorded.complete !== false,
        unsure: unsure.flatMap((u) => {
          const o = asObject(u) ?? {};
          const stage = stageOf(s.source, o);
          if (stage === undefined) return [];
          return typeof o.seq === "number" ? { stage, seq: o.seq } : { stage };
        }),
      };
      return;
    }
  }
}

/** The newest pass of the stage an event is about, ended or not. */
const latestOf = (s: Draft, e: RunEvent): number | undefined =>
  e.occurrence === undefined ? s.places.latest.get(placeOf(s, e))?.at : undefined;

/** A stand-in nothing asked for, as a person knows it. */
function unusedName(u: unknown): string {
  if (typeof u === "string") return u;
  const key = asText(asObject(u)?.key);
  if (key === undefined) return JSON.stringify(u);
  return asObject(u)?.kind === "wait" ? `the answer for ${key}` : key;
}

/** An event's message and code. */
function describe(e: RunEvent): string {
  const message = asText(e.raw.message) ?? asText(e.raw.error);
  const code = asText(e.raw.errorCode) ?? asText(e.raw.code) ?? asText(e.raw.reason_code);
  return message && code ? `${message} (${code})` : (message ?? code ?? "");
}

function finish(s: Draft, e: RunEvent): void {
  s.told = true;
  if (e.outcome !== undefined) s.outcome = e.outcome;
  const unused = e.raw.unused_receipts ?? e.raw.unusedStandIns;
  if (Array.isArray(unused) && !s.cut) {
    s.unused = unused.map(unusedName);
  }
  const said = s.cut
    ? "aborted"
    : (e.status ?? (e.outcome === "cancelled" ? "cancelled" : "finished"));
  const status = ENDS[said] ?? "failed";
  const why = s.cut ? "" : describe(e);
  if (status === "finished") end(s, status, asText(e.raw.reason_code));
  else
    end(s, status, [said === "aborted" ? "" : said, why].filter(Boolean).join(": ") || undefined);
}
