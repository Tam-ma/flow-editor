import { readValue, type SourceId, TOO_DEEP, tooDeepAt } from "@flow-editor/core";
import { clientOf } from "./clients/index.ts";
import { asLabel, asObject, asText } from "./values.ts";

/**
 * The lines a flow runner writes: one JSON object each, in an envelope its source chose. Each
 * source names the same things differently, so a line is read into one {@link RunEvent} by its
 * source's `Names`. Nothing here trusts the line: a value of the wrong type is left out,
 * and the line as written stays in `raw`.
 */
export interface RunEvent {
  /** The type as the runner wrote it. */
  type: string;
  /** Whether this editor knows the type. One it does not know is shown, and changes nothing. */
  known: boolean;
  /** The line it was on, from 1. */
  line: number;
  flowId?: string;
  flowVersion?: string;
  packVersion?: string;
  engine?: string;
  /** Which run it is about, when the runner says: a called flow has its own. */
  runId?: string;
  parentRunId?: string;
  /** In a replay against two versions in one stream (Brain), which of the two. */
  run?: "a" | "b";
  /** Written by a simulated runner: nothing it reports really happened. */
  simulated: boolean;
  stage?: string;
  action?: string;
  /** Which pass of the stage, from 1, when the runner counts them. */
  occurrence?: number;
  inputs?: unknown;
  outputs?: unknown;
  outcome?: string;
  /** Where the outcome or the answer came from, such as `recorded`, `control` or `limit`. */
  from?: string;
  status?: string;
  reason?: string;
  /** `engine.event`: the name of the engine's own event inside. */
  engineEvent?: string;
  raw: Record<string, unknown>;
}

/** One line of a runner's output, read; `bad` is one that is no event. */
export type ReadLine =
  { kind: "event"; event: RunEvent } | { kind: "bad"; line: number; text: string; reason: string };

const COMMON = [
  "run.started",
  "stage.started",
  "stage.paused",
  "stage.finished",
  "run.finished",
  "engine.event",
  "replay.diff",
  "replay.summary",
  // A step with no declared result: what its stand-in reports says next to nothing.
  "stub.undeclared",
  "error",
];

/** The types that say nothing without a stage. */
const NEEDS_STAGE = new Set([
  "stage.started",
  "stage.paused",
  "stage.finished",
  "wait.started",
  "wait.answered",
  "stub.undeclared",
]);

/** The stage an object names, the way the source names it. */
export function stageOf(source: SourceId, o: Record<string, unknown>): string | undefined {
  for (const name of clientOf(source).names.stage) {
    const s = asText(o[name]);
    if (s !== undefined) return s;
  }
  return undefined;
}

/** The event with the flow and version as the editor names them, for a run of the file `label`. */
export function inFile(source: SourceId, e: RunEvent, label: string | undefined): RunEvent {
  const client = clientOf(source);
  const of = label === undefined ? null : client.fileOf?.(label);
  if (!of || e.flowId === undefined) return e;
  return { ...e, flowId: client.flowId(of.file, e.flowId), flowVersion: of.version };
}

/** A pass count, when it is one. */
export function occurrenceOf(source: SourceId, o: Record<string, unknown>): number | undefined {
  const n = o[clientOf(source).names.occurrence];
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined;
}

/** Reads one line of `source`'s runner. Never throws. */
export function parseLine(source: SourceId, text: string, line = 1): ReadLine {
  let value: unknown;
  try {
    value = readValue(text);
  } catch {
    const reason =
      tooDeepAt(text) === undefined ? "the line is not JSON" : `the line is ${TOO_DEEP}`;
    return { kind: "bad", line, text, reason };
  }
  return readLine(source, value, line, text);
}

/** Reads what one line of `source`'s runner says; `text` is the line, for one that is no event. */
export function readLine(source: SourceId, value: unknown, line: number, text = ""): ReadLine {
  const bad = (reason: string): ReadLine => ({ kind: "bad", line, text, reason });
  const raw = asObject(value);
  if (!raw) return bad("the line is not a JSON object");
  const type = asText(raw.type);
  if (type === undefined) return bad("the line has no type");
  const names = clientOf(source).names;
  const stage = stageOf(source, raw);
  if (NEEDS_STAGE.has(type) && stage === undefined) return bad(`this ${type} names no stage`);
  const nested = asObject(raw.event);
  if (type === "engine.event" && !nested) return bad("this engine.event has no event in it");

  const event: RunEvent = {
    type,
    known: COMMON.includes(type) || names.types.includes(type),
    line,
    simulated: raw.simulated === true,
    raw,
  };
  const set = <K extends keyof RunEvent>(key: K, v: RunEvent[K] | undefined) => {
    if (v !== undefined) event[key] = v;
  };
  set("flowId", asText(raw[names.flowId]));
  set("flowVersion", asLabel(raw[names.flowVersion]));
  if (names.packVersion) set("packVersion", asLabel(raw[names.packVersion]));
  if (names.runId) set("runId", asText(raw[names.runId]));
  if (names.parentRunId) set("parentRunId", asText(raw[names.parentRunId]));
  set("engine", asLabel(raw.engine));
  if (raw.run === "a" || raw.run === "b") event.run = raw.run;
  set("stage", stage);
  set("action", asText(raw[names.action]));
  set("occurrence", occurrenceOf(source, raw));
  if ("inputs" in raw) event.inputs = raw.inputs;
  const outputs = names.outputs.find((n) => n in raw);
  if (outputs) event.outputs = raw[outputs];
  set("outcome", asText(raw.outcome));
  set("from", asText(raw.source));
  set("status", asText(raw.status));
  set("reason", asText(raw.reason));
  if (type === "engine.event" && nested) {
    set("engineEvent", asText(nested.type) ?? asText(nested.kind));
  }
  return { kind: "event", event };
}

/** Reads a whole recording: every line that is not empty, with the bad ones reported in place. */
export function parseStream(source: SourceId, text: string): ReadLine[] {
  const whole = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const out: ReadLine[] = [];
  whole.split("\n").forEach((l, i) => {
    const one = l.trim();
    if (one) out.push(parseLine(source, one, i + 1));
  });
  return out;
}

/** One side of a stream that holds a replay against two versions, with what is about both. */
export function sideOf(lines: readonly ReadLine[], side: "a" | "b"): ReadLine[] {
  return lines.filter((l) => l.kind === "bad" || l.event.run === undefined || l.event.run === side);
}
