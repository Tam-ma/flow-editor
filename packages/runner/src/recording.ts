import type { SourceId } from "@flow-editor/core";
import { clientOf, sourceOfLine } from "./clients/index.ts";
import { parseLine } from "./events.ts";
import { type RunState, reduceRun, startRun } from "./state.ts";
import { asObject, parsed } from "./values.ts";

/** The longest recording read, in characters. */
export const RECORDING_LIMIT = 64 * 1024 * 1024;
/** The lines read between two looks at the clock. */
const BATCH = 250;
/** How long it reads before it lets the window draw, in ms. */
const SLICE = 12;

/** The lines that are not empty, with their numbers, one at a time: a file may have very many. */
function* linesOf(text: string): Generator<{ text: string; line: number; end: number }> {
  let from = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (let line = 1; from < text.length; line++) {
    const at = text.indexOf("\n", from);
    const end = at < 0 ? text.length : at;
    const one = text.slice(from, end).trim();
    if (one) yield { text: one, line, end };
    from = end + 1;
  }
}

/** Refuses a file none of whose first lines the source's runner wrote. */
function checkSource(source: SourceId, text: string): void {
  let other: SourceId | null = null;
  let seen = 0;
  for (const l of linesOf(text)) {
    const raw = asObject(parsed(l.text));
    const whose = raw ? sourceOfLine(raw) : null;
    if (raw && clientOf(source).wrote(raw)) return;
    other ??= whose;
    if (++seen >= 100) break;
  }
  const { name } = clientOf(source);
  throw new Error(
    other
      ? `it is a run of ${clientOf(other).name}'s, not of ${name}'s`
      : `it has no recorded run of ${name}'s in it`,
  );
}

/** Reads a recorded run a slice at a time, so that the window stays usable. */
export async function readRecording(
  source: SourceId,
  text: string,
  opts: {
    /** How much was read, from 0 to 1. */
    onProgress?: (part: number) => void;
    signal?: AbortSignal;
    limit?: number;
  } = {},
): Promise<RunState> {
  const { onProgress, signal, limit = RECORDING_LIMIT } = opts;
  if (text.length > limit) throw new Error("the recording is too large to read");
  checkSource(source, text);
  let state = startRun(source);
  let batch: ReturnType<typeof parseLine>[] = [];
  let since = performance.now();
  for (const l of linesOf(text)) {
    batch.push(parseLine(source, l.text, l.line));
    if (batch.length < BATCH) continue;
    state = reduceRun(state, batch);
    batch = [];
    if (performance.now() - since < SLICE) continue;
    onProgress?.(l.end / text.length);
    await new Promise((r) => setTimeout(r));
    signal?.throwIfAborted();
    since = performance.now();
  }
  state = reduceRun(state, batch);
  onProgress?.(1);
  return state;
}
