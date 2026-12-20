import type { SourceId } from "@flow-editor/core";
import { asObject } from "./events.ts";

/**
 * What a step reports in place of its normal made-up result, so that a run can try a failure or
 * a refusal. Kept one way for every source, in the editor and in a file; each runner gets it in
 * its own format ({@link toRunnerFile}).
 */
export interface StandIn {
  outcome?: string;
  /** Merged into the normal outputs; `null` takes one away. */
  outputs?: Record<string, unknown>;
  /** What a person answers: the option, and words with it. */
  choice?: string;
  answer?: string;
}

/**
 * A step's stand-in on every visit, or one for each visit in turn. An empty one leaves that
 * visit its normal result, as do the visits after the last.
 */
export type StepStandIns = { every: StandIn } | { visits: readonly StandIn[] };

/** By step id, or `<flow>/<step>` for that flow only, which wins. */
export type StandIns = ReadonlyMap<string, StepStandIns>;

const SCHEMA = "flow-editor.stand-ins.v1";

/** The stand-ins as the file the owner saves. */
export function standInsText(flow: string, standIns: StandIns): string {
  const steps = Object.fromEntries(standIns);
  return `${JSON.stringify({ schema: SCHEMA, flow, steps }, null, 2)}\n`;
}

/** Why one stand-in cannot be read, or null. */
function wrongWith(v: unknown): string | null {
  const o = asObject(v);
  if (!o) return "a stand-in is an object";
  for (const [k, x] of Object.entries(o)) {
    if (k === "outputs") {
      if (!asObject(x)) return "outputs is an object";
    } else if (k === "outcome" || k === "choice" || k === "answer") {
      if (typeof x !== "string" || (x === "" && k !== "answer")) return `${k} is text`;
    } else {
      return `"${k}" is not a field of a stand-in`;
    }
  }
  return null;
}

/** Reads a saved file. Anything it does not know is refused: a typing error would do nothing. */
export function readStandIns(
  text: string,
): { flow: string | undefined; standIns: StandIns } | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return { error: "the file is not JSON" };
  }
  const file = asObject(value);
  if (file?.schema !== SCHEMA) return { error: "this is not a stand-ins file of the flow editor" };
  const steps = asObject(file.steps);
  if (!steps) return { error: "the file has no steps" };
  const standIns = new Map<string, StepStandIns>();
  for (const [step, v] of Object.entries(steps)) {
    const o = asObject(v) ?? {};
    const [only, ...more] = Object.keys(o);
    if (more.length || (only !== "every" && only !== "visits")) {
      return { error: `${step}: give either "every" or "visits"` };
    }
    if (only === "every") {
      const wrong = wrongWith(o.every);
      if (wrong) return { error: `${step}: ${wrong}` };
    } else if (!Array.isArray(o.visits)) {
      return { error: `${step}: visits is a list` };
    } else {
      for (const [i, x] of o.visits.entries()) {
        const wrong = wrongWith(x);
        if (wrong) return { error: `${step}, visit ${i + 1}: ${wrong}` };
      }
    }
    standIns.set(step, o as unknown as StepStandIns);
  }
  return { flow: typeof file.flow === "string" ? file.flow : undefined, standIns };
}

/** The stand-in for a visit, from 1; undefined for the normal result. */
export function standInFor(of: StepStandIns | undefined, visit: number): StandIn | undefined {
  const one = !of ? undefined : "every" in of ? of.every : of.visits[visit - 1];
  return one && Object.keys(one).length ? one : undefined;
}

const hasAnswer = (s: StandIn) => s.choice !== undefined || s.answer !== undefined;

/** What Brain's `--stubs` takes for one visit: the receipt is merged into the normal one. */
function brainEntry({ outcome, outputs, choice, answer }: StandIn) {
  const receipt = { ...(outcome === undefined ? {} : { outcome }), ...outputs };
  return {
    ...(Object.keys(receipt).length ? { receipt } : {}),
    ...(choice === undefined ? {} : { choice }),
    ...(answer === undefined ? {} : { answer }),
  };
}

/** Lite's receipts file has a list per step: an outcome, or a whole receipt, for each visit. */
function liteFile(standIns: StandIns) {
  const stages: Record<string, unknown[]> = {};
  const waits: Record<string, unknown[]> = {};
  for (const [step, of] of standIns) {
    if ("every" in of) {
      throw new Error(`${step}: Lite's runner takes results visit by visit, not for every visit`);
    }
    const asks = of.visits.some(hasAnswer);
    const list = of.visits.map((s, i) => {
      const at = `${step}, visit ${i + 1}`;
      if (asks) {
        if (s.choice === undefined || s.outcome !== undefined || s.outputs !== undefined) {
          throw new Error(`${at}: Lite's runner needs the option a person picks, and only that`);
        }
        return { choice: s.choice, ...(s.answer === undefined ? {} : { answer: s.answer }) };
      }
      if ((s.outcome === undefined) === (s.outputs === undefined)) {
        throw new Error(`${at}: Lite's runner needs either an outcome or a whole receipt`);
      }
      return s.outcome === undefined ? { receipt: s.outputs } : { outcome: s.outcome };
    });
    (asks ? waits : stages)[step] = list;
  }
  return { schema: "tamma.flow-receipts.v1", stages, waits };
}

/** The file the source's runner takes. Throws when the runner has no way to say one of them. */
export function toRunnerFile(source: SourceId, flow: string, standIns: StandIns): string {
  if (source === "desktop") return standInsText(flow, standIns);
  if (source === "lite") return `${JSON.stringify(liteFile(standIns), null, 2)}\n`;
  const steps = Object.fromEntries(
    [...standIns].map(([step, of]) => [
      step,
      "every" in of ? brainEntry(of.every) : of.visits.map(brainEntry),
    ]),
  );
  return `${JSON.stringify({ steps }, null, 2)}\n`;
}
