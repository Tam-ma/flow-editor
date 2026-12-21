/**
 * What Lite's runner runs on that the installers bring: Node, so that a Lite run needs nothing
 * installed. The runner itself is not in them: the editor downloads the release the flows name.
 * Node is pinned in `apps/flow-editor/lite-runner.json` by its version and the SHA-256 of each
 * system's archive, with the wrangler an older release gets on its first run. That file is the
 * only place they are named.
 *
 *   node scripts/lite-runner.ts node <version>              pins Node <version> from nodejs.org
 *   node scripts/lite-runner.ts fetch [--target <triple>]   puts the pinned Node where
 *       `tauri build --config src-tauri/tauri.lite-runner.conf.json` takes it from
 *   node scripts/lite-runner.ts unpack --release <commit> --to <dir> [--target <triple>]
 *       unpacks that release of the runner, checked by its SHA256SUMS and its COMMIT, with the
 *       pinned Node in its folder `node`, for the test of the real runner
 *
 * The target is the host's when it is not given. Each build is for one system.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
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
  node: NodePin;
  wrangler: WranglerPin;
}

/** The wrangler an older release of the runner gets with npx on its first run, which the editor
 * gets first: the package as the runner names it, and about how much it is, downloaded and
 * unpacked. */
export interface WranglerPin {
  package: string;
  download: number;
  unpacked: number;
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

/**
 * The parts of Node that the editor needs, in `lite-bundle.json`, in its resources folder
 * `lite-runner/`: the files under `resources` and those of the system. The fetch, the installers'
 * checks and the editor all go by that one list.
 */
const BUNDLE: { resources: string[]; unix: string[]; windows: string[] } = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "lite-bundle.json"), "utf8"),
);

/** The files of `lite-runner/` that the editor needs on `system`, by their place in it. */
export function nodeParts(system: string): string[] {
  return [...BUNDLE.resources, ...(system.includes("windows") ? BUNDLE.windows : BUNDLE.unix)];
}

const HEX = (n: number) => new RegExp(`^[0-9a-f]{${n}}$`);

/** Where the runner's releases are. */
const RELEASES = "Tam-ma/tamma-brain";

export const archiveOf = (system: string) => `tamma-flow-runner-${system}.tar.gz`;

/** A file of the release of `commit`. */
export const releaseUrlOf = (commit: string, file: string) =>
  `https://github.com/${RELEASES}/releases/download/flow-runner-${commit.slice(0, 7)}/${file}`;

function readWrangler(wrangler: unknown): WranglerPin {
  const w = (typeof wrangler === "object" && wrangler) as Partial<WranglerPin> | false;
  if (
    !w ||
    typeof w.package !== "string" ||
    !/^wrangler@\d+\.\d+\.\d+$/.test(w.package) ||
    typeof w.download !== "number" ||
    typeof w.unpacked !== "number"
  )
    throw new Error(`the pin names no wrangler, as wrangler@4.169.1 with its sizes`);
  return { package: w.package, download: w.download, unpacked: w.unpacked };
}

/** A pin, checked: Node, with a checksum for every system, and the wrangler. */
export function readPin(text: string): Pin {
  const pin = JSON.parse(text) as Partial<Pin>;
  return { node: readNode(pin.node), wrangler: readWrangler(pin.wrangler) };
}

/** The systems a build for `target` is for: one. */
export function systemsFor(target: string): System[] {
  const system = SYSTEMS.find((s) => s === target);
  if (!system) throw new Error(`there is no Node for ${target}`);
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
  if (!system) throw new Error(`there is no Node for ${platform} on ${arch}`);
  return system;
}

export interface Io {
  download: (url: string) => Promise<Uint8Array>;
}

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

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

/**
 * Puts the pinned Node for `target` in `out` (the `src-tauri` folder), in `lite-runner/node`.
 * Nothing is put in place unless it is the pinned one, whole.
 */
export async function fetchNode(pin: Pin, target: string, out: string, io: Io) {
  const [system] = systemsFor(target);
  if (!system) throw new Error(`there is no Node for ${target}`);
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(out, ".lite-runner-"));
  try {
    const node = join(stage, "node");
    await nodeFor(pin, system, node, join(stage, "node-archive"), io);
    for (const part of nodeParts(system))
      if (!existsSync(join(stage, part)))
        throw new Error(`${nodeArchiveOf(pin.node.version, system)} has no ${part}`);
    const resources = join(out, "lite-runner");
    rmSync(resources, { recursive: true, force: true });
    mkdirSync(resources);
    renameSync(node, join(resources, "node"));
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/**
 * Unpacks the release of `commit` for `system` in `to`, checked by its release's SHA256SUMS and by
 * its COMMIT, with the pinned Node in its folder `node`: the folder it makes, as the editor keeps
 * a release. For the test of the real runner.
 */
export async function unpackRelease(
  pin: Pin,
  commit: string,
  system: System,
  to: string,
  io: Io,
): Promise<string> {
  if (!HEX(40).test(commit)) throw new Error(`name a release by its whole commit, not ${commit}`);
  const file = archiveOf(system);
  const sums = sumsOf(
    new TextDecoder().decode(await io.download(releaseUrlOf(commit, "SHA256SUMS"))),
    "SHA256SUMS",
  );
  const listed = sums.get(file);
  if (!listed) throw new Error(`SHA256SUMS has no ${file}`);
  const bytes = await io.download(releaseUrlOf(commit, file));
  const got = sha(bytes);
  if (got !== listed)
    throw new Error(`${file} has the SHA-256 ${got}, and its release lists ${listed}`);
  mkdirSync(to, { recursive: true });
  writeFileSync(join(to, file), bytes);
  // A name relative to the folder: tar in Git's shell on Windows takes `C:` for a host.
  const tar = spawnSync("tar", ["-xzf", file], { cwd: to, encoding: "utf8" });
  if (tar.status !== 0) throw new Error(`tar could not unpack ${file}: ${tar.stderr || tar.error}`);
  rmSync(join(to, file));
  const top = join(to, `tamma-flow-runner-${system}`);
  const says = readFileSync(join(top, "COMMIT"), "utf8").trim();
  if (says !== commit) throw new Error(`${file} is of ${says}, not ${commit}`);
  await nodeFor(pin, system, join(top, "node"), join(to, ".node-archive"), io);
  return top;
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
      await fetchNode(pin, target, join(HERE, "..", "src-tauri"), { download });
      console.log(`Node ${pin.node.version} is in place for ${target}.`);
      return;
    }
    case "unpack": {
      const to = option("--to");
      const release = option("--release");
      if (!to || !release) throw new Error("say which and where: --release <commit> --to <dir>");
      const pin = readPin(readFileSync(PIN, "utf8"));
      const [system] = systemsFor(target);
      if (!system) throw new Error(`there is no runner for ${target}`);
      console.log(await unpackRelease(pin, release, system, to, { download }));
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
        "lite-runner.ts node <version> | fetch [--target <triple>] | unpack --release <commit> --to <dir>",
      );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
