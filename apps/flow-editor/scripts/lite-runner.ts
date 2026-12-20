/**
 * Lite's runner as the installers bring it: a release of tamma-brain, pinned in
 * `apps/flow-editor/lite-runner.json` by its commit and the SHA-256 of each system's archive. That
 * file is the only place it is named.
 *
 *   node scripts/lite-runner.ts pin <commit>                 pins the release flow-runner-<commit>
 *   node scripts/lite-runner.ts fetch [--target <triple>]    puts the pinned runner where
 *       `tauri build --config src-tauri/tauri.lite-runner.conf.json` takes it from
 *   node scripts/lite-runner.ts unpack --to <dir> [--target <triple>]
 *       unpacks the pinned archive as it is, for the test of the real runner
 *
 * Each archive is checked against its pinned checksum and its COMMIT against the pinned commit
 * before anything is put in place. The target is the host's when it is not given.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The systems a release has an archive for. */
export const SYSTEMS = [
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-pc-windows-msvc",
  "x86_64-unknown-linux-gnu",
] as const;
export type System = (typeof SYSTEMS)[number];

export interface Pin {
  repository: string;
  /** `flow-runner-<the commit's first 7>`. */
  release: string;
  commit: string;
  /** The SHA-256 of each system's archive. */
  archives: Record<string, string>;
}

/** The program's name in an archive, and the one Tauri takes a sidecar by. */
const PROGRAM = "tamma-brain-flows";
const UNIVERSAL = "universal-apple-darwin";
const HEX = (n: number) => new RegExp(`^[0-9a-f]{${n}}$`);

export const archiveOf = (system: string) => `tamma-flow-runner-${system}.tar.gz`;

export const urlOf = (pin: Pin, system: string) =>
  `https://github.com/${pin.repository}/releases/download/${pin.release}/${archiveOf(system)}`;

/** A pin, checked: one commit, its release, and a checksum for every system. */
export function readPin(text: string): Pin {
  const pin = JSON.parse(text) as Partial<Pin>;
  const { repository, release, commit, archives } = pin;
  if (typeof repository !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repository))
    throw new Error(`the pin names no repository: ${String(repository)}`);
  if (typeof commit !== "string" || !HEX(40).test(commit))
    throw new Error(`the pin's commit is not a whole one: ${String(commit)}`);
  if (release !== `flow-runner-${commit.slice(0, 7)}`)
    throw new Error(`the release ${String(release)} is not of the commit ${commit}`);
  if (typeof archives !== "object" || archives === null) throw new Error("the pin has no archives");
  const lacking = SYSTEMS.filter((s) => {
    const hash = archives[s];
    return typeof hash !== "string" || !HEX(64).test(hash);
  });
  if (lacking.length) throw new Error(`the pin has no SHA-256 for ${lacking.join(", ")}`);
  return { repository, release, commit, archives: { ...archives } };
}

/** A pin made from a release's SHA256SUMS. */
export function pinFrom(
  release: string,
  commit: string,
  sums: string,
  repository = "Tam-ma/tamma-brain",
): Pin {
  const hashes = new Map<string, string>();
  sums.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    const found = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line.trim());
    if (!found) throw new Error(`line ${i + 1} of SHA256SUMS is not "<sha-256>  <file>": ${line}`);
    hashes.set(found[2] ?? "", found[1] ?? "");
  });
  const archives: Record<string, string> = {};
  for (const system of SYSTEMS) {
    const hash = hashes.get(archiveOf(system));
    if (!hash) throw new Error(`SHA256SUMS has no ${archiveOf(system)} (${system})`);
    archives[system] = hash;
  }
  return readPin(JSON.stringify({ repository, release, commit, archives }));
}

/** The archives a build for `target` needs: a universal Mac build takes both of the Mac's. */
export function archivesFor(target: string): System[] {
  if (target === UNIVERSAL) return ["aarch64-apple-darwin", "x86_64-apple-darwin"];
  const system = SYSTEMS.find((s) => s === target);
  if (!system) throw new Error(`there is no runner for ${target}`);
  return [system];
}

/** The system this is, as a release names it. */
export function hostTarget(platform: string, arch: string): System {
  const of: Record<string, System> = {
    "darwin arm64": "aarch64-apple-darwin",
    "darwin x64": "x86_64-apple-darwin",
    "win32 x64": "x86_64-pc-windows-msvc",
    "linux x64": "x86_64-unknown-linux-gnu",
  };
  const system = of[`${platform} ${arch}`];
  if (!system) throw new Error(`there is no runner for ${platform} on ${arch}`);
  return system;
}

export interface Io {
  download: (url: string) => Promise<Uint8Array>;
  /** Makes one program of several, each for one processor. */
  merge?: (parts: string[], to: string) => void;
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const exe = (system: string) => (system.includes("windows") ? ".exe" : "");

/** Each file under `dir`, by its path there, with its checksum. */
function filesOf(dir: string, under = dir): Map<string, string> {
  const files = new Map<string, string>();
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) for (const [k, v] of filesOf(path, under)) files.set(k, v);
    else files.set(relative(under, path).split("\\").join("/"), sha(readFileSync(path)));
  }
  return files;
}

/** The archive of `system`, checked, unpacked in `dir`: the folder it makes. */
async function unpacked(pin: Pin, system: System, dir: string, io: Io): Promise<string> {
  const bytes = await io.download(urlOf(pin, system));
  const got = sha(bytes);
  if (got !== pin.archives[system])
    throw new Error(
      `${archiveOf(system)} has the SHA-256 ${got}, and ${pin.archives[system]} is pinned: it is not the archive of ${pin.release}`,
    );
  const file = archiveOf(system);
  writeFileSync(join(dir, file), bytes);
  // A name relative to the folder: tar in Git's shell on Windows takes `C:` for a host.
  const tar = spawnSync("tar", ["-xzf", file], { cwd: dir, encoding: "utf8" });
  if (tar.status !== 0) throw new Error(`tar could not unpack ${file}: ${tar.stderr || tar.error}`);
  rmSync(join(dir, file));
  const top = join(dir, `tamma-flow-runner-${system}`);
  const commit = readFileSync(join(top, "COMMIT"), "utf8").trim();
  if (commit !== pin.commit)
    throw new Error(`${archiveOf(system)} is of ${commit}, and ${pin.commit} is pinned`);
  return top;
}

/**
 * Puts the pinned runner for `target` in `out` (the `src-tauri` folder): each program as the
 * sidecar `binaries/tamma-brain-flows-<system>`, and the Worker it starts and its COMMIT in
 * `lite-runner/`. Nothing is put in place unless every archive is the pinned one.
 */
export async function fetchRunner(pin: Pin, target: string, out: string, io: Io) {
  const systems = archivesFor(target);
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(out, ".lite-runner-"));
  try {
    const tops: string[] = [];
    for (const system of systems) {
      const dir = join(stage, system);
      mkdirSync(dir);
      tops.push(await unpacked(pin, system, dir, io));
    }
    const workers = tops.map((t) => filesOf(join(t, "lite-worker")));
    const first = JSON.stringify([...(workers[0] ?? [])].sort());
    if (workers.some((w) => JSON.stringify([...w].sort()) !== first))
      throw new Error(`the archives of ${systems.join(" and ")} have different Workers`);

    const binaries = join(out, "binaries");
    const resources = join(out, "lite-runner");
    for (const old of readdirSync(out).includes("binaries") ? readdirSync(binaries) : [])
      if (old.startsWith(`${PROGRAM}-`)) rmSync(join(binaries, old));
    rmSync(resources, { recursive: true, force: true });
    mkdirSync(binaries, { recursive: true });
    mkdirSync(resources);
    const programs = systems.map((system, i) => {
      const to = join(binaries, `${PROGRAM}-${system}${exe(system)}`);
      renameSync(join(tops[i] ?? "", `${PROGRAM}${exe(system)}`), to);
      chmodSync(to, 0o755);
      return to;
    });
    if (target === UNIVERSAL) {
      const merge = io.merge ?? lipo;
      const to = join(binaries, `${PROGRAM}-${UNIVERSAL}`);
      merge(programs, to);
      chmodSync(to, 0o755);
    }
    renameSync(join(tops[0] ?? "", "lite-worker"), join(resources, "lite-worker"));
    writeFileSync(join(resources, "COMMIT"), `${pin.commit}\n`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** Unpacks the pinned archive of `system` in `to`, as it is: the folder it makes. */
export async function unpackRunner(pin: Pin, system: System, to: string, io: Io) {
  mkdirSync(to, { recursive: true });
  return unpacked(pin, system, to, io);
}

function lipo(parts: string[], to: string) {
  const made = spawnSync("lipo", ["-create", "-output", to, ...parts], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(`lipo could not join ${parts.join(", ")}: ${made.stderr}`);
}

async function download(url: string): Promise<Uint8Array> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status} ${answer.statusText}`);
  return new Uint8Array(await answer.arrayBuffer());
}

const HERE = dirname(fileURLToPath(import.meta.url));
const PIN = join(HERE, "..", "lite-runner.json");

async function main(args: string[]) {
  const option = (name: string) => {
    const at = args.indexOf(name);
    return at < 0 ? undefined : args[at + 1];
  };
  const target = option("--target") ?? hostTarget(process.platform, process.arch);
  switch (args[0]) {
    case "fetch": {
      const pin = readPin(readFileSync(PIN, "utf8"));
      await fetchRunner(pin, target, join(HERE, "..", "src-tauri"), { download });
      console.log(`Lite's runner of ${pin.release} is in place for ${target}.`);
      return;
    }
    case "unpack": {
      const to = option("--to");
      if (!to) throw new Error("say where: --to <dir>");
      const pin = readPin(readFileSync(PIN, "utf8"));
      const [system, other] = archivesFor(target);
      if (!system || other) throw new Error(`unpack one system's archive, not ${target}'s`);
      console.log(await unpackRunner(pin, system, to, { download }));
      return;
    }
    case "pin": {
      const asked = args[1] ?? "";
      if (!/^[0-9a-f]{7,40}$/.test(asked)) throw new Error("say which commit: pin <commit>");
      const old = readPin(readFileSync(PIN, "utf8"));
      const release = `flow-runner-${asked.slice(0, 7)}`;
      const api = `https://api.github.com/repos/${old.repository}/releases/tags/${release}`;
      const about = (await (await fetch(api)).json()) as { target_commitish?: string };
      const commit = about.target_commitish ?? "";
      if (!HEX(40).test(commit) || !commit.startsWith(asked))
        throw new Error(`${release} is not a release of ${asked}: ${JSON.stringify(about)}`);
      const sums = new TextDecoder().decode(
        await download(
          `https://github.com/${old.repository}/releases/download/${release}/SHA256SUMS`,
        ),
      );
      const pin = pinFrom(release, commit, sums, old.repository);
      writeFileSync(PIN, `${JSON.stringify(pin, null, 2)}\n`);
      console.log(`Pinned ${release} (${commit}).`);
      return;
    }
    default:
      throw new Error(
        "lite-runner.ts pin <commit> | fetch [--target <triple>] | unpack --to <dir>",
      );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
