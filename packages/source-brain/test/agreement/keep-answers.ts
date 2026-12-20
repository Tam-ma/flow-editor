// Keeps the harness's answers as the fixture, one case a line:
// `pnpm exec tsx keep-answers.ts <answers.json> <tamma commit>`.
import { readFileSync, writeFileSync } from "node:fs";

const [answers, commit] = process.argv.slice(2);
if (!answers || !commit) throw new Error("usage: keep-answers.ts <answers.json> <tamma commit>");
const all = JSON.parse(readFileSync(answers, "utf8")) as Record<string, unknown>;
const lines = (v: unknown) =>
  Array.isArray(v)
    ? JSON.stringify(v)
    : `{\n${Object.entries(v as object)
        .map(([name, x]) => `    ${JSON.stringify(name)}: ${JSON.stringify(x)}`)
        .join(",\n")}\n  }`;
const body = Object.entries(all).map(([name, v]) => `  "${name}": ${lines(v)}`);
writeFileSync(
  new URL("../../fixtures/agreement/tamma.json", import.meta.url),
  `{\n  "commit": "${commit}",\n${body.join(",\n")}\n}\n`,
);
