import type { SourceId } from "@flow-editor/core";
import { clientOf } from "./clients/index.ts";
import { asObject, parsed } from "./values.ts";

/** What a step reports in place of its normal made-up result, to try a failure. */
export interface Result {
  outcome?: string;
  outputs?: Record<string, unknown>;
}

/** What a person answers a step that asks: the option, and words with it. */
export interface Answer {
  choice?: string;
  answer?: string;
}

/**
 * One on every visit to a step, or one for each visit in turn. An empty one leaves that visit
 * its normal, as do the visits after the last.
 */
export type PerVisit<T> = { every: T } | { visits: readonly T[] };

/** A step's stand-ins: it may ask a person and still report, each in a turn of its own. */
export interface StepStandIns {
  results?: PerVisit<Result>;
  answers?: PerVisit<Answer>;
}

/**
 * By step id, or `<flow>/<step>` for that flow only, which wins. Kept one way for every source,
 * in the editor and in a file; each runner gets them in its own format ({@link toRunnerFile}).
 */
export type StandIns = ReadonlyMap<string, StepStandIns>;

const SCHEMA = "flow-editor.stand-ins.v1";

/** The stand-ins as the file the owner saves. */
export function standInsText(flow: string, standIns: StandIns): string {
  const steps = Object.fromEntries(standIns);
  return `${JSON.stringify({ schema: SCHEMA, flow, steps }, null, 2)}\n`;
}

/** The fields each kind has, and whether a value fits one. */
const FIELDS: Record<string, Record<string, (v: unknown) => string | null>> = {
  results: {
    outcome: (v) => (typeof v === "string" && v ? null : "outcome is text"),
    outputs: (v) => (asObject(v) ? null : "outputs is an object"),
  },
  answers: {
    choice: (v) => (typeof v === "string" && v ? null : "choice is text"),
    answer: (v) => (typeof v === "string" ? null : "answer is text"),
  },
};

/** Why one result or answer cannot be read, or null. */
function wrongWith(kind: string, v: unknown): string | null {
  const o = asObject(v);
  if (!o) return "a stand-in is an object";
  for (const [k, x] of Object.entries(o)) {
    const check = FIELDS[kind]?.[k];
    const wrong = check ? check(x) : `"${k}" is not a field of ${kind}`;
    if (wrong) return wrong;
  }
  return null;
}

/** Why a step's stand-ins cannot be read, or null. */
function wrongStep(step: string, v: unknown): string | null {
  const kinds = Object.entries(asObject(v) ?? {});
  if (!kinds.length || kinds.some(([k]) => !FIELDS[k])) {
    return `${step}: give "results", "answers" or both`;
  }
  for (const [kind, of] of kinds) {
    const o = asObject(of) ?? {};
    const [only, ...more] = Object.keys(o);
    if (more.length || (only !== "every" && only !== "visits")) {
      return `${step}: give either "every" or "visits"`;
    }
    if (only === "every") {
      const wrong = wrongWith(kind, o.every);
      if (wrong) return `${step}: ${wrong}`;
    } else if (!Array.isArray(o.visits)) {
      return `${step}: visits is a list`;
    } else {
      for (const [i, x] of o.visits.entries()) {
        const wrong = wrongWith(kind, x);
        if (wrong) return `${step}, visit ${i + 1}: ${wrong}`;
      }
    }
  }
  return null;
}

/** Reads a saved file. Anything it does not know is refused: a typing error would do nothing. */
export function readStandIns(
  text: string,
): { flow: string | undefined; standIns: StandIns } | { error: string } {
  const value = parsed(text);
  if (value === undefined) return { error: "the file is not JSON" };
  const file = asObject(value);
  if (file?.schema !== SCHEMA) return { error: "this is not a stand-ins file of the flow editor" };
  const steps = asObject(file.steps);
  if (!steps) return { error: "the file has no steps" };
  const standIns = new Map<string, StepStandIns>();
  for (const [step, v] of Object.entries(steps)) {
    const wrong = wrongStep(step, v);
    if (wrong) return { error: wrong };
    standIns.set(step, v as StepStandIns);
  }
  return { flow: typeof file.flow === "string" ? file.flow : undefined, standIns };
}

/** The file the source's runner takes. Throws when the runner has no way to say one of them. */
export const toRunnerFile = (source: SourceId, flow: string, standIns: StandIns): string =>
  clientOf(source).standInsFile(flow, standIns);
