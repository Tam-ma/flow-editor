// Writes the agreement cases for the harness: `pnpm exec tsx write-cases.ts <cases.json>`.
import { writeFileSync } from "node:fs";
import { cases } from "./cases.ts";

const out = process.argv[2];
if (!out) throw new Error("usage: write-cases.ts <cases.json>");
writeFileSync(out, JSON.stringify(cases()));
