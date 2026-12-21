import type { Order, RunRequest } from "@flow-editor/runner";
import type { SimulatedRun } from "@flow-editor/runner/simulated";

/** What a run that was recorded wrote, and the code it ended with. */
export interface Recorded {
  text: string;
  code: number;
}

type Line = Record<string, unknown>;
const list = (v: unknown): Line[] => (Array.isArray(v) ? (v as Line[]) : []);

const linesOf = (recorded: Recorded): Line[] =>
  recorded.text
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

/** The pauses of the run: where, why, and the order it then went on with. */
function pausesOf(lines: readonly Line[]) {
  const at = lines.flatMap((l, i) => (l.type === "stage.paused" ? [i] : []));
  return at.map((i) => {
    const rest = lines.slice(i + 1);
    const ended = rest.find((l) => l.type === "stage.finished");
    const started = rest.findIndex((l) => l.type === "stage.started");
    const next = started < 0 ? undefined : rest[started + 1];
    const went: Order["type"] =
      ended?.outcome === "abort"
        ? "abort"
        : next?.type === "stage.paused" && next.reason === "step"
          ? "step"
          : "resume";
    return { stage: String(lines[i]?.stage_id), reason: lines[i]?.reason, went };
  });
}

/**
 * Why the request is not for the run that was recorded; null when it is. A runner asked otherwise
 * would have done otherwise, so a test that plays the run has to ask for it.
 */
export function mismatch(recorded: Recorded, request: RunRequest): string | null {
  const lines = linesOf(recorded);
  const start = lines.find((l) => l.type === "run.started");
  // It never came to a run, which it may do whatever it is asked.
  if (!start) return null;
  if (start.mode !== request.mode) return `it is a ${start.mode}`;

  const paused = new Set<string>();
  for (const { stage, reason } of pausesOf(lines)) {
    paused.add(stage);
    if (reason === "breakpoint" && !request.breakpoints.includes(stage)) {
      return `it pauses before ${stage}, which has no breakpoint`;
    }
  }
  const started = lines.flatMap((l) => (l.type === "stage.started" ? [String(l.stage_id)] : []));
  const through = started.find((s) => request.breakpoints.includes(s) && !paused.has(s));
  if (through !== undefined) return `it does not pause before ${through}`;
  if (request.step && started[0] !== undefined && !paused.has(started[0])) {
    return "it does not pause before each step";
  }

  if (request.mode !== "sandbox") return null;
  const given = JSON.parse(request.standIns ?? "{}") as { stages?: object; waits?: object };
  const unused = list(lines.find((l) => l.type === "run.finished")?.unused_receipts);
  for (const [kind, type, fields] of [
    ["stages", "stage.finished", ["outcome"]],
    ["waits", "wait.answered", ["choice", "answer"]],
  ] as const) {
    const used = lines.filter((l) => l.type === type && l.source === "scripted");
    const all = (given[kind] ?? {}) as Record<string, unknown>;
    const left = unused.filter((u) => u.kind === kind.slice(0, -1));
    const steps = [...used.map((l) => l.stage_id), ...left.map((u) => u.key), ...Object.keys(all)];
    for (const step of new Set(steps.map(String))) {
      const got = list(all[step]);
      const took = used.filter((l) => l.stage_id === step);
      const over = Number(left.find((u) => u.key === step)?.count ?? 0);
      const same = took.every((l, i) => fields.every((f) => l[f] === got[i]?.[f]));
      if (!same || got.length !== took.length + over) {
        return `it was made with other ${kind === "waits" ? "answers" : "results"} for ${step}`;
      }
    }
  }
  return null;
}

/**
 * Writes a recorded run's lines again. At each pause it waits for the order the run went on with,
 * and takes no other.
 */
export function playRun(
  recorded: Recorded,
  emit: (line: string) => void,
): Omit<SimulatedRun, "order"> & { order(order: Order): void } {
  const pauses = pausesOf(linesOf(recorded));
  let wake = () => {};
  /** The pause it is at; null between them. */
  let at: (typeof pauses)[number] | null = null;
  let gone = false;
  return {
    order({ type }) {
      if (!at) throw new Error(`the recorded run was given no ${type} here`);
      if (type !== at.went)
        throw new Error(`the recorded run went on with ${at.went}, not ${type}`);
      at = null;
      wake();
    },
    inputEnded() {
      gone = true;
      wake();
    },
    done: Promise.resolve().then(async () => {
      let n = 0;
      for (const line of recorded.text.split("\n").filter(Boolean)) {
        emit(line);
        if (!line.includes('"type":"stage.paused"')) continue;
        at = pauses[n++] ?? null;
        while (at && !gone) {
          await new Promise<void>((r) => {
            wake = r;
          });
        }
        if (gone) break;
      }
      return recorded.code;
    }),
  };
}
