// Pins what `tamma-brain-flows versions` says about each version case. Run it with a built
// tamma-brain-flows from the pinned commit:
//
//   pnpm tsx packages/source-lite/test/agreement/generate-versions.ts <binary> <commit>
//
// It makes a temporary git repository whose base commit holds the published sample packs
// (1.0.0 and 1.1.0) and the release manifests, adds each case as a new pack file, and saves the findings of
// `versions --base HEAD --json` to fixtures/agreement/tamma-versions.json.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packText, releaseText, text } from "../helpers.ts";
import { buildVersion, versionCases } from "./version-cases.ts";

const [binary, commit] = process.argv.slice(2);
if (!binary || !commit) {
  process.stderr.write("usage: generate-versions.ts <tamma-brain-flows binary> <commit>\n");
  process.exit(2);
}
const root = mkdtempSync(join(tmpdir(), "lite-versions-"));
const run = (cmd: string, args: string[]) => {
  const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8" });
  if (r.error) throw r.error;
  return r;
};
try {
  const packs = join(root, "crates", "tamma-brain-core", "packs", "sample-pack");
  mkdirSync(packs, { recursive: true });
  mkdirSync(join(root, "deploy", "lite", "r2", "packs"), { recursive: true });
  writeFileSync(join(packs, "pack.json"), packText["1.0.0"]);
  writeFileSync(join(packs, "pack-1.1.0.json"), packText["1.1.0"]);
  for (const [path, body] of Object.entries(releaseText)) {
    const file = join(root, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  run("git", ["init", "-q"]);
  run("git", ["add", "."]);
  run("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base"]);
  const cases: Record<string, unknown> = {};
  for (const c of versionCases) {
    const doc = buildVersion(c);
    const file = join(packs, `pack-${doc.version}.json`);
    writeFileSync(file, text(doc));
    const r = run(binary, ["versions", "--base", "HEAD", "--json", "--root", root]);
    rmSync(file);
    cases[c.name] = JSON.parse(r.stdout);
  }
  const target = fileURLToPath(
    new URL("../../fixtures/agreement/tamma-versions.json", import.meta.url),
  );
  writeFileSync(
    target,
    `${JSON.stringify({ tool: "tamma-brain-flows versions --json", commit, cases }, null, 2)}\n`,
  );
  process.stdout.write(`wrote ${target}\n`);
} finally {
  rmSync(root, { recursive: true, force: true });
}
