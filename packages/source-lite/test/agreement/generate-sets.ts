// Pins what `tamma-brain-flows versions` says about each set of pack files. Run it with a built
// tamma-brain-flows from the pinned commit:
//
//   pnpm tsx packages/source-lite/test/agreement/generate-sets.ts <binary> <commit>
//
// Each case gets its own temporary git repository: `base` and the release
// manifests committed, `head` written over it. Each is also laid out as a flows folder and checked
// with `versions --packs`; `folder` has the answers.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { releaseText } from "../helpers.ts";
import { inFolder, setCases } from "./set-cases.ts";

const [binary, commit] = process.argv.slice(2);
if (!binary || !commit) {
  process.stderr.write("usage: generate-sets.ts <tamma-brain-flows binary> <commit>\n");
  process.exit(2);
}
const cases: Record<string, unknown> = {};
const folder: Record<string, unknown> = {};
for (const c of setCases) {
  const root = mkdtempSync(join(tmpdir(), "lite-sets-"));
  const run = (cmd: string, args: string[]) => {
    const r = spawnSync(cmd, args, { cwd: root, encoding: "utf8" });
    if (r.error) throw r.error;
    return r;
  };
  const put = (files: Record<string, string>) => {
    for (const [path, body] of Object.entries(files)) {
      for (const to of [`crates/tamma-brain-core/packs/${path}`, `lite/${inFolder(path)}`]) {
        const file = join(root, ...to.split("/"));
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, body);
      }
    }
  };
  try {
    mkdirSync(join(root, "deploy", "lite", "r2", "packs"), { recursive: true });
    for (const [path, body] of Object.entries(releaseText)) {
      const file = join(root, ...path.split("/"));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, body);
    }
    put(c.base);
    run("git", ["init", "-q"]);
    run("git", ["add", "."]);
    run("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "b"]);
    put(c.head);
    cases[c.name] = JSON.parse(run(binary, ["versions", "--base", "HEAD", "--json"]).stdout);
    const first = Object.keys(c.base).length ? [] : ["--first"];
    const r = run(binary, ["versions", "--packs", "lite", "--base", "HEAD", ...first, "--json"]);
    folder[c.name] = r.stdout.trim() ? JSON.parse(r.stdout) : { refused: r.stderr.trim() };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const target = fileURLToPath(new URL("../../fixtures/agreement/tamma-sets.json", import.meta.url));
writeFileSync(
  target,
  `${JSON.stringify({ tool: "tamma-brain-flows versions --json", commit, cases, folder }, null, 2)}\n`,
);
process.stdout.write(`wrote ${target}\n`);
