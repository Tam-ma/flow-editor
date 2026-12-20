/**
 * Lite's runner as the installers bring it: a release of tamma-brain, and the Node that its
 * wrangler runs on, so that a Lite run needs nothing installed. Both are pinned in
 * `apps/flow-editor/lite-runner.json`: the release by its commit, Node by its version, and each by
 * the SHA-256 of each system's archive. That file is the only place they are named.
 *
 *   node scripts/lite-runner.ts pin <commit>                 pins the release flow-runner-<commit>
 *   node scripts/lite-runner.ts node <version>               pins Node <version> from nodejs.org
 *   node scripts/lite-runner.ts fetch [--target <triple>]    puts the pinned runner and Node where
 *       `tauri build --config src-tauri/tauri.lite-runner.conf.json` takes them from
 *   node scripts/lite-runner.ts unpack --to <dir> [--target <triple>]
 *       unpacks the pinned archive as it is, with its Node, for the test of the real runner
 *
 * Each archive is checked against its pinned checksum, and the runner's COMMIT against the pinned
 * commit, before anything is put in place. The target is the host's when it is not given.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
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
import { inflateRawSync } from "node:zlib";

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
  node: NodePin;
}

/** The Node the runner's `npx wrangler` runs on: its version, and the SHA-256 of each archive. */
export interface NodePin {
  /** `24.24.0`, without the `v`. */
  version: string;
  archives: Record<string, string>;
}

/** The oldest Node that the runner's wrangler starts on. */
const OLDEST_NODE = [22, 12] as const;

/** How nodejs.org names the archive of each system. Windows's is only a zip. */
const NODE_ARCHIVES: Record<System, string> = {
  "aarch64-apple-darwin": "darwin-arm64.tar.gz",
  "x86_64-apple-darwin": "darwin-x64.tar.gz",
  "x86_64-pc-windows-msvc": "win-x64.zip",
  "x86_64-unknown-linux-gnu": "linux-x64.tar.gz",
};

/** npm's npx, which the `npx` beside Node runs. */
const NPX_CLI = "node_modules/npm/bin/npx-cli.js";

/**
 * The `npx` of Node's archives for macOS and Linux is a link, which an installer does not keep:
 * this runs npm's npx with the Node beside it instead. The runner finds it on the PATH, so `$0` is
 * its whole path.
 */
const NPX = `#!/bin/sh
# npm's npx, with the Node beside it: Lite's runner starts wrangler with it.
here=$(dirname "$0")
exec "$here/node" "$here/${NPX_CLI}" "$@"
`;

export function nodeArchiveOf(version: string, system: string) {
  const of = NODE_ARCHIVES[system as System];
  if (!of) throw new Error(`there is no Node for ${system}`);
  return `node-v${version}-${of}`;
}

export const nodeUrlOf = (version: string, system: string) =>
  `https://nodejs.org/dist/v${version}/${nodeArchiveOf(version, system)}`;

/** A version of Node, checked: whole, and new enough for the runner. */
function nodeVersion(version: unknown): string {
  const parts = typeof version === "string" ? /^(\d+)\.(\d+)\.(\d+)$/.exec(version) : null;
  if (!parts) throw new Error(`the pin's Node is no version, as 24.24.0: ${String(version)}`);
  const [major, minor] = [Number(parts[1]), Number(parts[2])];
  const [least, less] = OLDEST_NODE;
  if (major < least || (major === least && minor < less))
    throw new Error(`Node ${version} is older than ${least}.${less}, which the runner needs`);
  return version as string;
}

function readNode(node: unknown): NodePin {
  if (typeof node !== "object" || node === null) throw new Error("the pin names no Node");
  const { version, archives } = node as Partial<NodePin>;
  const checked = nodeVersion(version);
  if (typeof archives !== "object" || archives === null)
    throw new Error("the pin has no archives of Node");
  const lacking = SYSTEMS.filter((s) => {
    const hash = archives[s];
    return typeof hash !== "string" || !HEX(64).test(hash);
  });
  if (lacking.length) throw new Error(`the pin has no SHA-256 of Node for ${lacking.join(", ")}`);
  return { version: checked, archives: { ...archives } };
}

/** `<sha-256>  <file>` lines, by file. */
function sumsOf(sums: string, name: string): Map<string, string> {
  const hashes = new Map<string, string>();
  sums.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    const found = /^([0-9a-f]{64}) [ *](\S+)$/.exec(line.trim());
    if (!found) throw new Error(`line ${i + 1} of ${name} is not "<sha-256>  <file>": ${line}`);
    hashes.set(found[2] ?? "", found[1] ?? "");
  });
  return hashes;
}

/** Node's part of the pin, made from nodejs.org's SHASUMS256.txt of that version. */
export function nodePinFrom(version: string, sums: string): NodePin {
  const checked = nodeVersion(version);
  const hashes = sumsOf(sums, "SHASUMS256.txt");
  const archives: Record<string, string> = {};
  for (const system of SYSTEMS) {
    const name = nodeArchiveOf(checked, system);
    const hash = hashes.get(name);
    if (!hash) throw new Error(`SHASUMS256.txt has no ${name} (${system})`);
    archives[system] = hash;
  }
  return readNode({ version: checked, archives });
}

/** The program's name in an archive, and the one Tauri takes a sidecar by. */
/**
 * The parts of Lite's runner that the editor needs, in `lite-bundle.json`: the program beside the
 * editor's, and in its resources folder `lite-runner/` the files under `resources` and those of the
 * system. The fetch, the installers' checks and the editor all go by that one list.
 */
const BUNDLE: { program: string; resources: string[]; unix: string[]; windows: string[] } =
  JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "lite-bundle.json"), "utf8"),
  );

const PROGRAM = BUNDLE.program;

/** The files of `lite-runner/` that the editor needs on `system`, by their place in it. */
export function bundleParts(system: string): string[] {
  return [...BUNDLE.resources, ...(system.includes("windows") ? BUNDLE.windows : BUNDLE.unix)];
}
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
  return { repository, release, commit, archives: { ...archives }, node: readNode(pin.node) };
}

/** A pin made from a release's SHA256SUMS, with the Node pinned before. */
export function pinFrom(
  release: string,
  commit: string,
  sums: string,
  node: NodePin,
  repository = "Tam-ma/tamma-brain",
): Pin {
  const hashes = sumsOf(sums, "SHA256SUMS");
  const archives: Record<string, string> = {};
  for (const system of SYSTEMS) {
    const hash = hashes.get(archiveOf(system));
    if (!hash) throw new Error(`SHA256SUMS has no ${archiveOf(system)} (${system})`);
    archives[system] = hash;
  }
  return readPin(JSON.stringify({ repository, release, commit, archives, node }));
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

/** Whether two folders, as `filesOf` has them, have the same files. */
const same = (a: Map<string, string>, b: Map<string, string>) =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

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

/**
 * The files of a zip, by their paths in it; folders are left out. Node's for Windows comes only as
 * a zip, and not every tar reads one (Git's on Windows does not).
 */
export function unzip(bytes: Uint8Array): Map<string, Uint8Array> {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const broken = (what: string) => new Error(`it is not a zip that can be read: ${what}`);
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--)
    if (b.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw broken("it has no end of its list of files");
  let count = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) {
    const locator = end - 20;
    if (locator < 0 || b.readUInt32LE(locator) !== 0x07064b50) throw broken("no zip64 locator");
    const end64 = Number(b.readBigUInt64LE(locator + 8));
    if (b.readUInt32LE(end64) !== 0x06064b50) throw broken("no zip64 end");
    count = Number(b.readBigUInt64LE(end64 + 32));
    at = Number(b.readBigUInt64LE(end64 + 48));
  }
  const files = new Map<string, Uint8Array>();
  for (let n = 0; n < count; n++) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw broken(`file ${n + 1} of its list`);
    const flags = b.readUInt16LE(at + 8);
    const method = b.readUInt16LE(at + 10);
    let size = b.readUInt32LE(at + 20);
    let whole = b.readUInt32LE(at + 24);
    const [named, extra, comment] = [28, 30, 32].map((o) => b.readUInt16LE(at + o)) as [
      number,
      number,
      number,
    ];
    let local = b.readUInt32LE(at + 42);
    const name = b.toString("utf8", at + 46, at + 46 + named);
    // Sizes and places too large for 32 bits are in the zip64 field, in this order.
    for (let e = at + 46 + named; e + 4 <= at + 46 + named + extra; ) {
      const [id, length] = [b.readUInt16LE(e), b.readUInt16LE(e + 2)];
      if (id === 0x0001) {
        let f = e + 4;
        const next = () => {
          const v = Number(b.readBigUInt64LE(f));
          f += 8;
          return v;
        };
        if (whole === 0xffffffff) whole = next();
        if (size === 0xffffffff) size = next();
        if (local === 0xffffffff) local = next();
      }
      e += 4 + length;
    }
    at += 46 + named + extra + comment;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw broken(`${name} is encrypted`);
    if (b.readUInt32LE(local) !== 0x04034b50) throw broken(`${name} is not where its list says`);
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    const data = b.subarray(start, start + size);
    if (method === 0) files.set(name, new Uint8Array(data));
    else if (method === 8) files.set(name, new Uint8Array(inflateRawSync(data)));
    else throw broken(`${name} is packed in a way this does not read (${method})`);
    if (files.get(name)?.length !== whole) throw broken(`${name} is not of its size`);
  }
  return files;
}

/** What a run needs of Node's archive for Windows, as its paths under its folder. */
const NEEDED_ON_WINDOWS = (path: string) =>
  ["node.exe", "npx.cmd", "LICENSE"].includes(path) || path.startsWith("node_modules/npm/");

/**
 * The pinned Node for `system`, checked, as the folder `to`: Node, the npx beside it, npm and
 * Node's licence, and nothing else of its archive. `work` is a folder to unpack it in.
 */
async function nodeFor(pin: Pin, system: System, to: string, work: string, io: Io) {
  const { version } = pin.node;
  const name = nodeArchiveOf(version, system);
  const bytes = await io.download(nodeUrlOf(version, system));
  const got = sha(bytes);
  if (got !== pin.node.archives[system])
    throw new Error(
      `${name} has the SHA-256 ${got}, and ${pin.node.archives[system]} is pinned: it is not Node ${version} for ${system}`,
    );
  const top = name.replace(/\.(tar\.gz|zip)$/, "");
  mkdirSync(to, { recursive: true });
  if (system.includes("windows")) {
    for (const [path, data] of unzip(bytes)) {
      if (!path.startsWith(`${top}/`)) continue;
      const inside = path.slice(top.length + 1);
      if (!NEEDED_ON_WINDOWS(inside)) continue;
      if (inside.split("/").some((p) => p === ".." || p === "" || /[:\\]/.test(p)))
        throw new Error(`${name} has a file outside its folder: ${path}`);
      mkdirSync(dirname(join(to, inside)), { recursive: true });
      writeFileSync(join(to, inside), data);
    }
  } else {
    mkdirSync(work, { recursive: true });
    writeFileSync(join(work, name), bytes);
    const tar = spawnSync("tar", ["-xzf", name], { cwd: work, encoding: "utf8" });
    if (tar.status !== 0)
      throw new Error(`tar could not unpack ${name}: ${tar.stderr || tar.error}`);
    const from = join(work, top);
    renameSync(join(from, "bin", "node"), join(to, "node"));
    mkdirSync(join(to, "node_modules"));
    renameSync(join(from, "lib", "node_modules", "npm"), join(to, "node_modules", "npm"));
    renameSync(join(from, "LICENSE"), join(to, "LICENSE"));
    writeFileSync(join(to, "npx"), NPX);
    for (const program of ["node", "npx"]) chmodSync(join(to, program), 0o755);
    rmSync(work, { recursive: true, force: true });
  }
  const needs = system.includes("windows")
    ? ["node.exe", "npx.cmd", NPX_CLI, "LICENSE"]
    : ["node", "npx", NPX_CLI, "LICENSE"];
  for (const file of needs)
    if (!existsSync(join(to, file))) throw new Error(`${name} has no ${file}`);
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
 * sidecar `binaries/tamma-brain-flows-<system>`, and the Worker it starts, its COMMIT and the
 * pinned Node in `lite-runner/`. Nothing is put in place unless every archive is the pinned one.
 */
export async function fetchRunner(pin: Pin, target: string, out: string, io: Io) {
  const systems = archivesFor(target);
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(out, ".lite-runner-"));
  try {
    const tops: string[] = [];
    const nodes: string[] = [];
    for (const system of systems) {
      const dir = join(stage, system);
      mkdirSync(dir);
      const top = await unpacked(pin, system, dir, io);
      const node = join(dir, "node");
      await nodeFor(pin, system, node, join(dir, "node-archive"), io);
      // Every part the editor needs, before anything is put in place.
      const program = `${PROGRAM}${exe(system)}`;
      if (!existsSync(join(top, program)))
        throw new Error(`${archiveOf(system)} has no ${program}`);
      for (const part of bundleParts(system)) {
        const [first, ...rest] = part.split("/");
        const inNode = first === "node";
        if (!existsSync(inNode ? join(node, ...rest) : join(top, part)))
          throw new Error(
            `${inNode ? nodeArchiveOf(pin.node.version, system) : archiveOf(system)} has no ${part}`,
          );
      }
      tops.push(top);
      nodes.push(node);
    }
    const [worker, ...others] = tops.map((t) => filesOf(join(t, "lite-worker")));
    if (worker && others.some((w) => !same(w, worker)))
      throw new Error(`the archives of ${systems.join(" and ")} have different Workers`);
    const [npm, ...otherNpms] = nodes.map((n) => filesOf(join(n, "node_modules", "npm")));
    if (npm && otherNpms.some((n) => !same(n, npm)))
      throw new Error(`the archives of Node for ${systems.join(" and ")} have different npm`);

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
    const merge = io.merge ?? lipo;
    if (target === UNIVERSAL) {
      const to = join(binaries, `${PROGRAM}-${UNIVERSAL}`);
      merge(programs, to);
      chmodSync(to, 0o755);
    }
    renameSync(join(tops[0] ?? "", "lite-worker"), join(resources, "lite-worker"));
    writeFileSync(join(resources, "COMMIT"), `${pin.commit}\n`);
    const node = join(resources, "node");
    renameSync(nodes[0] ?? "", node);
    if (target === UNIVERSAL) {
      // One Node of the two, as of the runner.
      const first = join(stage, "node-of-the-first");
      renameSync(join(node, "node"), first);
      merge([first, join(nodes[1] ?? "", "node")], join(node, "node"));
      chmodSync(join(node, "node"), 0o755);
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * Unpacks the pinned archive of `system` in `to`, as it is, with the pinned Node in its folder
 * `node`, as the editor's resources have it: the folder it makes.
 */
export async function unpackRunner(pin: Pin, system: System, to: string, io: Io) {
  mkdirSync(to, { recursive: true });
  const top = await unpacked(pin, system, to, io);
  await nodeFor(pin, system, join(top, "node"), join(to, ".node-archive"), io);
  return top;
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
      console.log(
        `Lite's runner of ${pin.release}, and Node ${pin.node.version}, are in place for ${target}.`,
      );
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
      const pin = pinFrom(release, commit, sums, old.node, old.repository);
      writeFileSync(PIN, `${JSON.stringify(pin, null, 2)}\n`);
      console.log(`Pinned ${release} (${commit}).`);
      return;
    }
    case "node": {
      const version = (args[1] ?? "").replace(/^v/, "");
      if (!/^\d+\.\d+\.\d+$/.test(version))
        throw new Error("say which version of Node: node <version>, as 24.24.0");
      const old = readPin(readFileSync(PIN, "utf8"));
      const sums = new TextDecoder().decode(
        await download(`https://nodejs.org/dist/v${version}/SHASUMS256.txt`),
      );
      const pin = readPin(JSON.stringify({ ...old, node: nodePinFrom(version, sums) }));
      writeFileSync(PIN, `${JSON.stringify(pin, null, 2)}\n`);
      console.log(`Pinned Node ${version}.`);
      return;
    }
    default:
      throw new Error(
        "lite-runner.ts pin <commit> | node <version> | fetch [--target <triple>] | unpack --to <dir>",
      );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
