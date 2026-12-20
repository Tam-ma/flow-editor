#!/usr/bin/env node
/**
 * The simulated runner as a program, with the arguments and the stdin orders of a real one:
 *
 *   node simulated-runner.ts flow dry-run|sandbox|replay --definition <file> [--project <dir>]
 *     [--engine N] [--break <stage>]… [--step] [--events <recorded.jsonl>] [--results <file>]
 *   node simulated-runner.ts flow --version
 *
 * As every runner must, it cancels the run when its stdin ends or its stdout cannot be written:
 * whoever started it is gone. Nothing it reports happens: see src/simulated.ts.
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import type { RunMode } from "../src/runner.ts";
import { simulateRun } from "../src/simulated.ts";

function read() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      definition: { type: "string" },
      project: { type: "string" },
      engine: { type: "string" },
      break: { type: "string", multiple: true },
      step: { type: "boolean" },
      events: { type: "string" },
      results: { type: "string" },
      version: { type: "boolean" },
    },
  });
  const [flow, mode] = positionals;
  if (flow === "flow" && values.version) {
    console.log("simulated");
    process.exit(0);
  }
  if (flow !== "flow" || !["dry-run", "sandbox", "replay"].includes(mode ?? "")) {
    throw new Error("the first words are: flow dry-run, flow sandbox or flow replay");
  }
  if (!values.definition) throw new Error("--definition is needed");
  if (mode === "replay" && !values.events) throw new Error("a replay needs --events");
  const engine = values.engine === undefined ? undefined : Number(values.engine);
  if (engine !== undefined && !Number.isInteger(engine)) throw new Error("--engine is a number");
  return {
    mode: mode as RunMode,
    definition: readFileSync(values.definition, "utf8"),
    ...(engine === undefined ? {} : { engine }),
    ...(values.events ? { recording: readFileSync(values.events, "utf8") } : {}),
    ...(values.results ? { results: readFileSync(values.results, "utf8") } : {}),
    breakpoints: values.break ?? [],
    step: values.step ?? false,
  };
}

let options: ReturnType<typeof read>;
try {
  options = read();
} catch (e) {
  console.error(`simulated runner: ${e instanceof Error ? e.message : e}`);
  process.exit(2);
}
const run = simulateRun({
  ...options,
  stepMs: Number(process.env.SIMULATED_STEP_MS ?? 0),
  emit: (line) => process.stdout.write(`${line}\n`),
});
process.stdout.on("error", () => run.inputEnded());
const input = createInterface({ input: process.stdin });
input.on("line", (line) => run.order(line));
input.on("close", () => run.inputEnded());
process.exitCode = await run.done;
input.close();
process.stdin.destroy();
