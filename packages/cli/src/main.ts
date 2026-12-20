#!/usr/bin/env -S npx tsx
import { run } from "./run.ts";

process.exitCode = run(process.argv.slice(2), {
  out: (l) => process.stdout.write(`${l}\n`),
  err: (l) => process.stderr.write(`${l}\n`),
  cwd: process.cwd(),
});
