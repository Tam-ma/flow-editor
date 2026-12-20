// Pins what `tamma-brain-flows validate --packs` says about each folder of packs. Run it with a
// built tamma-brain-flows from the pinned commit, on macOS or Linux (it makes links):
//
//   pnpm tsx packages/source-lite/test/agreement/generate-folder.ts <binary> <commit>
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { folderCases, makeFolder } from "./folder-cases.ts";

const [binary, commit] = process.argv.slice(2);
if (!binary || !commit) {
  process.stderr.write("usage: generate-folder.ts <tamma-brain-flows binary> <commit>\n");
  process.exit(2);
}
const cases: Record<string, unknown> = {};
for (const c of folderCases) {
  const dir = mkdtempSync(join(tmpdir(), "lite-folder-"));
  try {
    makeFolder(dir, c);
    const r = spawnSync(binary, ["validate", "--packs", dir, "--json"], { encoding: "utf8" });
    if (r.error) throw r.error;
    // One thing out of place stops it, without a report.
    cases[c.name] = r.stdout.trim()
      ? Object.fromEntries(
          (JSON.parse(r.stdout) as { origin: string; issues: unknown[] }[])
            .filter((x) => x.issues.length)
            .map((x) => [x.origin, x.issues]),
        )
      : { refused: r.stderr.trim().replaceAll(dir, "<folder>") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const target = fileURLToPath(
  new URL("../../fixtures/agreement/tamma-folder.json", import.meta.url),
);
const tool = "tamma-brain-flows validate --packs <folder> --json";
writeFileSync(target, `${JSON.stringify({ tool, commit, cases }, null, 2)}\n`);
process.stdout.write(`wrote ${target}\n`);
