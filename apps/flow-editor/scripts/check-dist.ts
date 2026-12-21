/**
 * Checks that the page the app packages has nothing of the in-memory host: no made-up updater,
 * no made-up flows, no hook for Playwright on `window`.
 *
 *   node scripts/check-dist.ts [dist]
 *
 * Run from apps/flow-editor after `pnpm build`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Words only the in-memory host and its seeds have, each kept as it is by the minifier. */
export const MARKS = [
  "__memoryHost",
  "__release",
  "no restart was asked for",
  "/memory/tamma-desktop",
  "/memory/flows",
];

/** Each file under `dir` and the marks it has. */
export function marked(dir: string): { file: string; marks: string[] }[] {
  const out: { file: string; marks: string[] }[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const path = join(d, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(js|mjs|html)$/.test(name)) {
        const text = readFileSync(path, "utf8");
        const marks = MARKS.filter((m) => text.includes(m));
        if (marks.length) out.push({ file: path, marks });
      }
    }
  };
  walk(dir);
  return out;
}

function main(dir = "dist") {
  const found = marked(dir);
  if (!readdirSync(dir).length) throw new Error(`${dir} is empty: build it first`);
  for (const { file, marks } of found)
    console.error(
      `::error file=${file}::the packaged page has the in-memory host: ${marks.join(", ")}`,
    );
  if (found.length) process.exit(1);
  console.log(`${dir} has nothing of the in-memory host`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv[2]);
