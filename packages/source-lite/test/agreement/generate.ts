// Pins what tamma-brain says about each agreement case. Run it after a tamma-brain contract
// change, with a built tamma-brain-flows from that commit:
//
//   pnpm tsx packages/source-lite/test/agreement/generate.ts <tamma-brain-flows binary> <commit>
//
// It writes every case to a temporary folder, runs `tamma-brain-flows validate --json` on them,
// and saves each case's issues to fixtures/agreement/tamma-validate.json.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { text } from "../helpers.ts";
import { build, cases } from "./cases.ts";

const [binary, commit] = process.argv.slice(2);
if (!binary || !commit) {
  process.stderr.write("usage: generate.ts <tamma-brain-flows binary> <tamma-brain commit>\n");
  process.exit(2);
}
const dir = mkdtempSync(join(tmpdir(), "lite-agreement-"));
try {
  const files = cases.map((c, i) => {
    const file = join(dir, `case-${i}.json`);
    writeFileSync(file, text(build(c)));
    return file;
  });
  const r = spawnSync(binary, ["validate", "--json", ...files], { encoding: "utf8" });
  if (r.error) throw r.error;
  const report = JSON.parse(r.stdout) as { origin: string; issues: unknown[] }[];
  const byFile = new Map(report.map((x) => [x.origin, x.issues]));
  const out = {
    tool: "tamma-brain-flows validate --json",
    commit,
    cases: Object.fromEntries(cases.map((c, i) => [c.name, byFile.get(files[i] as string)])),
  };
  const target = fileURLToPath(
    new URL("../../fixtures/agreement/tamma-validate.json", import.meta.url),
  );
  writeFileSync(target, `${JSON.stringify(out, null, 2)}\n`);
  process.stdout.write(`wrote ${target}\n`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
