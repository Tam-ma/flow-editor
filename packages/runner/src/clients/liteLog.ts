import { asObject, asText, parsed } from "../values.ts";
import type { Unpacked } from "./client.ts";

type Raw = Record<string, unknown>;

/** Every event of a run of Lite's gateway, from its first: what its runner takes as a recording. */
function check(events: readonly Raw[]): void {
  const wrong = events.findIndex((e, i) => e.seq !== i + 1);
  if (wrong >= 0) {
    const seq = JSON.stringify(events[wrong]?.seq) ?? "none";
    throw new Error(`it is not a run's whole history: event ${wrong + 1} has seq ${seq}`);
  }
  if (events[0]?.kind !== "run.started") throw new Error("it does not begin with run.started");
  const of = (e: Raw) => JSON.stringify([e.flow_id, e.flow_version, e.pack_version]);
  const first = of(events[0]);
  if (events.some((e) => of(e) !== first)) {
    throw new Error("it mixes runs of different flows or versions");
  }
}

/**
 * The lines the runner would have written of a run that its gateway kept the events of. An event
 * says where the run went next: a step is over once the run has left it, waits at it for a person,
 * or tried an action there again. How it ended is in none of them.
 */
function fromGateway(events: readonly Raw[]): Raw[] {
  check(events);
  const first = events[0] as Raw;
  const { flow_id, flow_version, pack_version } = first;
  const run = { flow_id, flow_version, pack_version, run_id: "recorded" };
  const out: Raw[] = [];
  const add = (type: string, rest: Raw) => out.push({ ...run, type, ...rest });
  const visits = new Map<string, number>();
  let at: string | undefined;
  /** It reported an action since it began. */
  let acted = false;
  const begin = (stage: string) => {
    const visit = (visits.get(stage) ?? 0) + 1;
    visits.set(stage, visit);
    add("stage.started", { stage_id: stage, visit });
    at = stage;
    acted = false;
  };
  const leave = () => {
    if (at !== undefined) add("stage.finished", { stage_id: at, visit: visits.get(at) });
    at = undefined;
  };
  for (const e of events) {
    const stage = asText(e.stage_id);
    const to = asText(e.to_stage);
    if (e.kind === "run.started") add("run.started", {});
    add("engine.event", { event: e });
    if (e.kind === "stage.changed" && to !== undefined) {
      leave();
      begin(to);
    } else if (e.kind === "action.outcome" && stage !== undefined) {
      if (acted) leave();
      if (at === undefined) begin(stage);
      acted = true;
    } else if (e.kind === "run.awaiting_human" && stage !== undefined) {
      if (at === undefined) begin(stage);
      leave();
      const { reason_code, action_key } = e;
      add("wait.started", { stage_id: stage, wait: { reason_code, action_key } });
    } else if (e.kind === "run.resumed" && stage !== undefined && asText(e.choice) !== undefined) {
      add("wait.answered", { stage_id: stage, choice: e.choice });
    } else if (e.kind === "run.finished") {
      leave();
      add("run.finished", { outcome: e.outcome, reason_code: e.reason_code });
    }
  }
  return out;
}

/**
 * A recording as `tamma-brain-flows run replay --events` reads it: its own lines or its gateway's
 * events, each one for each line, in an array, or in the `events` of the gateway's answer.
 */
export function unpack(text: string): Unpacked | null {
  const whole = parsed(text);
  let all: unknown[];
  if (whole === undefined) {
    const from = text.search(/\S/);
    const end = text.indexOf("\n", from);
    const first = asObject(parsed(text.slice(from, end < 0 ? undefined : end)));
    // Its own lines are read one at a time, as there may be very many.
    if (!first || "schema" in first || !isEvent(first)) return null;
    all = text
      .split("\n")
      .filter((l) => l.trim())
      .map(parsed);
  } else {
    const events = asObject(whole)?.events;
    all = Array.isArray(whole) ? whole : Array.isArray(events) ? events : [whole];
    if (!Array.isArray(whole) && !Array.isArray(events) && "schema" in (asObject(whole) ?? {})) {
      return null;
    }
  }
  const lines = all.map(asObject);
  if (lines.some((l) => l && "schema" in l)) {
    if (!lines.every((l) => l && isLine(l))) throw new Error("not all of it is a run of Lite's");
    return { lines: lines as Raw[], routeOnly: false };
  }
  if (!lines[0] || !isEvent(lines[0])) return null;
  const bad = lines.findIndex((l) => !l || !isEvent(l));
  if (bad >= 0) throw new Error(`its event ${bad + 1} cannot be read`);
  return { lines: fromGateway(lines as Raw[]), routeOnly: true };
}

/** Whether Lite's runner wrote it. */
export const isLine = (line: Raw) => /^tamma\.flow-runner\.v\d+$/.test(asText(line.schema) ?? "");

/** Whether it is one of the gateway's events, which have no schema of their own. */
const isEvent = (e: Raw) => asText(e.kind) !== undefined && typeof e.seq === "number";
