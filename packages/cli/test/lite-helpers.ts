import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import { type CliIO, type ExecResult, run } from "../src/run.ts";

// These tests start git many times, which is slow on a busy machine and on Windows.
vi.setConfig({ testTimeout: 60_000 });

const lite = fileURLToPath(new URL("../../source-lite/", import.meta.url));
export const samples = join(lite, "fixtures", "packs", "sample-pack");
export const read = (name: string) => readFileSync(join(samples, name), "utf8");

export interface Call {
  cmd: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
}

export function sh(cmd: string, args: string[], cwd: string): ExecResult {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    ...(r.error ? { error: r.error } : {}),
  };
}

/** What `release --check` prints when all is well. */
export const UP_TO_DATE = "the release manifest is up to date\n";

/**
 * Runs the CLI. Git is the real one; `answer` stands in for tamma-brain-flows, whose default
 * is the empty report of a run that did nothing, and `release` for its `release --check`.
 */
export function cli(
  argv: string[],
  cwd: string,
  answer: (c: Call) => Partial<ExecResult> = () => ({}),
  release: Partial<ExecResult> = { stdout: UP_TO_DATE },
) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: Call[] = [];
  const io: CliIO = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    exec: (cmd, args, opts) => {
      const c: Call = { cmd, args, cwd: opts.cwd, ...(opts.env ? { env: opts.env } : {}) };
      calls.push(c);
      if (cmd === "git") return sh(cmd, args, opts.cwd);
      return {
        status: 0,
        stdout: "",
        stderr: "",
        ...(c.args.includes("release") ? release : answer(c)),
      };
    },
  };
  const code = run(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n"), calls };
}

export const isTool = (c: Call, sub: string) => c.cmd !== "git" && c.args.includes(sub);

const PACKS = "crates/tamma-brain-core/packs";
/** How tamma-brain-flows names a sample pack of its checkout. */
export const originOf = (file: string) => `${PACKS}/sample-pack/${file}`;

/** Where tamma-brain keeps a gateway version's release manifest. */
export const manifest = (gateway: string) => `deploy/lite/releases/${gateway}.json`;

/** A git repository with `files` committed, on its branch and as `origin/main`. */
export function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "fe-tb-"));
  put(root, files);
  const git = (...args: string[]) => {
    const r = sh("git", args, root);
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  git("init", "-q");
  // The bytes written here are the bytes committed, whatever the machine's own settings.
  git("config", "core.autocrlf", "false");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

export function put(root: string, files: Record<string, string>): void {
  for (const [path, body] of Object.entries(files)) {
    const file = join(root, ...path.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
}

const contract = (name: string) => readFileSync(join(lite, "contract", name), "utf8");

const releaseOf = (v: string) =>
  readFileSync(join(lite, "fixtures", "releases", `${v}.json`), "utf8");

/** The Cargo manifests that give a checkout's gateway its version. */
export const gateway = (version: string): Record<string, string> => ({
  "Cargo.toml": `[workspace.package]\nversion = "${version}"\n`,
  "crates/tamma-brain-core/Cargo.toml": "[package]\nversion.workspace = true\n",
});

let template: string | undefined;

/**
 * A tamma-brain checkout: the exported contract, the release manifests and the sample
 * packs, all published. Each
 * test gets a copy of one repository, which is much quicker than making it again.
 */
export function checkout(): { root: string; packs: string } {
  template ??= repo({
    "schemas/flows/v1/lite-pack.schema.json": contract("lite-pack.schema.json"),
    "schemas/flows/v1/lite-catalog.json": contract("lite-catalog.json"),
    ...gateway("0.2.0"),
    [manifest("0.1.0")]: releaseOf("0.1.0"),
    [manifest("0.2.0")]: releaseOf("0.2.0"),
    [originOf("pack.json")]: read("pack.json"),
    [originOf("pack-1.1.0.json")]: read("pack-1.1.0.json"),
    [originOf("pack-1.1.1.json")]: read("pack-1.1.1.json"),
  });
  const root = mkdtempSync(join(tmpdir(), "fe-tb-"));
  cpSync(template, root, { recursive: true });
  return { root, packs: join(root, ...PACKS.split("/"), "sample-pack") };
}
