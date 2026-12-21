import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  archiveOf,
  fetchNode,
  hostTarget,
  nodeArchiveOf,
  nodeParts,
  nodePinFrom,
  nodeUrlOf,
  type Pin,
  readPin,
  releaseUrlOf,
  SYSTEMS,
  systemsFor,
  unpackRelease,
  unzip,
} from "../scripts/lite-runner.ts";

/**
 * What Lite's runner runs with that the installers bring: Node, pinned, and put in place. The runner
 * itself is no part of them: the editor gets the release the flows name.
 */

const app = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const repo = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
/** An expression of a GitHub workflow, as it is written there. */
const gha = (expression: string) => `\${{ ${expression} }}`;

const COMMIT = "abc1234def5678901234567890abcdef12345678";
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "lite-runner-test-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** An archive laid out as a release's: the program, the Worker it starts, and COMMIT. */
function archive(triple: string, { commit = COMMIT, worker = "export default {}" } = {}) {
  const dir = scratch();
  const top = join(dir, `tamma-flow-runner-${triple}`);
  mkdirSync(join(top, "lite-worker", "worker"), { recursive: true });
  const exe = triple.includes("windows") ? "tamma-brain-flows.exe" : "tamma-brain-flows";
  writeFileSync(join(top, exe), `program for ${triple}`);
  writeFileSync(join(top, "COMMIT"), `${commit}\n`);
  writeFileSync(join(top, "lite-worker", "index.js"), worker);
  writeFileSync(join(top, "lite-worker", "package.json"), "{}");
  writeFileSync(join(top, "lite-worker", "worker", "shim.mjs"), "");
  const made = spawnSync("tar", ["-czf", "a.tar.gz", `tamma-flow-runner-${triple}`], { cwd: dir });
  expect(made.status, String(made.stderr)).toBe(0);
  return new Uint8Array(readFileSync(join(dir, "a.tar.gz")));
}

const NODE = "24.24.0";

/** A zip as Node's for Windows is: each file under its path, some stored and some deflated. */
function zip(files: Record<string, string>) {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  Object.entries(files).forEach(([name, text], i) => {
    const raw = Buffer.from(text);
    const method = i % 2 ? 8 : 0;
    const data = method ? deflateRawSync(raw) : raw;
    const path = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(path.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, path, data);
    central.push(entry, path);
    at += local.length + path.length + data.length;
  });
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, dir, end]));
}

/**
 * An archive laid out as nodejs.org's: Node, the npm that brings npx, and what a run does not
 * need. Its `node` says what it is asked, so that the npx put beside it can be tried.
 */
function nodeArchive(system: string, { npm = "npx" } = {}) {
  const top = nodeArchiveOf(NODE, system).replace(/\.(tar\.gz|zip)$/, "");
  if (system.includes("windows"))
    return zip({
      [`${top}/node.exe`]: `node for ${system}`,
      [`${top}/npx.cmd`]: "npx for Windows",
      [`${top}/npm.cmd`]: "npm for Windows",
      [`${top}/LICENSE`]: "Node's licence",
      [`${top}/node_modules/npm/bin/npx-cli.js`]: npm,
      [`${top}/node_modules/npm/package.json`]: "{}",
    });
  const dir = scratch();
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(dir, top, path)), { recursive: true });
    writeFileSync(join(dir, top, path), text, { mode: 0o755 });
  };
  put("bin/node", `#!/bin/sh\necho "node for ${system}: $*"\n`);
  put("bin/npx", "a link, in the real one");
  put("LICENSE", "Node's licence");
  put("include/node/node.h", "");
  put("lib/node_modules/npm/bin/npx-cli.js", npm);
  put("lib/node_modules/npm/package.json", "{}");
  const made = spawnSync("tar", ["-czf", "n.tar.gz", top], { cwd: dir });
  expect(made.status, String(made.stderr)).toBe(0);
  return new Uint8Array(readFileSync(join(dir, "n.tar.gz")));
}

const WRANGLER = { package: "wrangler@4.169.1", download: 80_000_000, unpacked: 410_000_000 };

const pinOf = (nodes: Record<string, Uint8Array> = {}): Pin => ({
  node: {
    version: NODE,
    archives: Object.fromEntries(SYSTEMS.map((s) => [s, sha(nodes[s] ?? s)])),
  },
  wrangler: { ...WRANGLER },
});

/** A release's SHA256SUMS, of each archive given. */
const sumsOf = (archives: Record<string, Uint8Array>) =>
  `${Object.entries(archives)
    .map(([s, bytes]) => `${sha(bytes)}  ${archiveOf(s)}`)
    .join("\n")}\n`;

/** Downloads from `archives`, `nodes` and the release's sums by name; notes each address asked. */
const from = (
  archives: Record<string, Uint8Array>,
  nodes: Record<string, Uint8Array> = {},
  sums = sumsOf(archives),
) => {
  const asked: string[] = [];
  return {
    asked,
    download: async (url: string) => {
      asked.push(url);
      if (url.endsWith("/SHA256SUMS")) return new TextEncoder().encode(sums);
      const runner = SYSTEMS.find((s) => url.endsWith(`/${archiveOf(s)}`));
      const node = SYSTEMS.find((s) => url === nodeUrlOf(NODE, s));
      const bytes = (runner && archives[runner]) || (node && nodes[node]);
      if (!bytes) throw new Error(`no ${url}`);
      return bytes;
    },
  };
};

describe("the pin", () => {
  it("names the Node the runner runs on, new enough for it, with a checksum for every system", () => {
    const { node } = readPin(readFileSync(app("lite-runner.json"), "utf8"));
    const [major = 0, minor = 0] = node.version.split(".").map(Number);
    expect(major > 22 || (major === 22 && minor >= 12), node.version).toBe(true);
    expect(Object.keys(node.archives).sort()).toEqual([...SYSTEMS].sort());
    for (const hash of Object.values(node.archives)) expect(hash).toMatch(/^[0-9a-f]{64}$/);
    const v = node.version;
    expect(nodeUrlOf(v, "x86_64-pc-windows-msvc")).toBe(
      `https://nodejs.org/dist/v${v}/node-v${v}-win-x64.zip`,
    );
    expect(nodeArchiveOf(v, "aarch64-apple-darwin")).toBe(`node-v${v}-darwin-arm64.tar.gz`);
    expect(nodeArchiveOf(v, "x86_64-apple-darwin")).toBe(`node-v${v}-darwin-x64.tar.gz`);
    expect(nodeArchiveOf(v, "x86_64-unknown-linux-gnu")).toBe(`node-v${v}-linux-x64.tar.gz`);
  });

  it("names no release of the runner: the editor gets the one the flows name", () => {
    const text = readFileSync(app("lite-runner.json"), "utf8");
    const pin = JSON.parse(text);
    expect(Object.keys(pin).sort()).toEqual(["node", "wrangler"]);
    expect(text).not.toContain("flow-runner-");
    expect(text).not.toContain("tamma-brain");
  });

  it("names the wrangler an older runner gets on its first run, with about how much that is", () => {
    const { wrangler } = readPin(readFileSync(app("lite-runner.json"), "utf8"));
    expect(wrangler.package).toMatch(/^wrangler@\d+\.\d+\.\d+$/);
    expect(wrangler.download).toBeGreaterThan(10_000_000);
    expect(wrangler.unpacked).toBeGreaterThan(wrangler.download);
    const host = readFileSync(app("src-tauri/src/runner/tools.rs"), "utf8");
    expect(host).toContain('include_str!("../../../lite-runner.json")');
  });

  it("refuses one that is not whole", () => {
    const good = pinOf();
    const bad = (change: object) => () => readPin(JSON.stringify({ ...good, ...change }));
    expect(bad({})).not.toThrow();
    const node = (change: object) => bad({ node: { ...good.node, ...change } });
    expect(bad({ node: undefined })).toThrow(/Node/);
    expect(node({ version: "22.11.0" })).toThrow(/22\.12/);
    expect(node({ version: "v24.1.0" })).toThrow(/Node/);
    expect(node({ version: "22.12.0" })).not.toThrow();
    expect(node({ archives: { ...good.node.archives, "aarch64-apple-darwin": "" } })).toThrow(
      /Node.*aarch64-apple-darwin/,
    );
    const wrangler = (change: object) => bad({ wrangler: { ...good.wrangler, ...change } });
    expect(bad({ wrangler: undefined })).toThrow(/wrangler/);
    expect(wrangler({ package: "wrangler@latest" })).toThrow(/wrangler/);
    expect(wrangler({ download: "80 MB" })).toThrow(/wrangler/);
  });

  it("takes Node's checksums from nodejs.org's SHASUMS256.txt, and refuses sums that leave a system out", () => {
    const names = SYSTEMS.map((s) => nodeArchiveOf(NODE, s));
    const other = [`node-v${NODE}-darwin-arm64.tar.xz`, `node-v${NODE}-win-x64.7z`, "node.exe"];
    const lines = [...other, ...names].map((n, i) => `${String(i % 10).repeat(64)}  ${n}`);
    const node = nodePinFrom(NODE, `${lines.join("\n")}\n`);
    expect(node).toEqual({
      version: NODE,
      archives: Object.fromEntries(SYSTEMS.map((s, i) => [s, String(i + 3).repeat(64)])),
    });
    expect(() => nodePinFrom(NODE, lines.slice(0, -1).join("\n"))).toThrow(/linux-x64/);
    expect(() => nodePinFrom("22.3.0", lines.join("\n"))).toThrow(/22\.12/);
  });

  it("is the only place Node is named: the builds take it from there", () => {
    const { node } = readPin(readFileSync(app("lite-runner.json"), "utf8"));
    const builds = [
      ".github/workflows/installers.yml",
      ".github/workflows/ci.yml",
      "apps/flow-editor/src-tauri/tauri.lite-runner.conf.json",
    ].map((f) => readFileSync(repo(f), "utf8"));
    for (const text of builds) {
      expect(text).not.toContain(node.version);
      expect(text).not.toContain("nodejs.org");
    }
    expect(builds[0]).toContain("scripts/lite-runner.ts fetch");
    expect(builds[0]).toContain("--config src-tauri/tauri.lite-runner.conf.json");
    // Only Node goes in the installers: no program of the runner beside the editor's.
    const overlay = JSON.parse(builds[2] ?? "");
    expect(overlay.bundle.externalBin).toBeUndefined();
    expect(overlay.bundle.resources).toEqual({ "lite-runner/": "lite-runner/" });
    const ignored = readFileSync(app("src-tauri/.gitignore"), "utf8");
    expect(ignored).toContain("/lite-runner/");
    expect(ignored).not.toContain("/binaries/");
  });
});

describe("the parts of the bundle", () => {
  it("are Node's, in one list, which the fetch, the installers and the editor all check", () => {
    const manifest = JSON.parse(readFileSync(app("lite-bundle.json"), "utf8"));
    expect(manifest.program).toBeUndefined();
    expect(nodeParts("x86_64-pc-windows-msvc")).toEqual([
      "node/LICENSE",
      "node/node_modules/npm/bin/npx-cli.js",
      "node/node.exe",
      "node/npx.cmd",
    ]);
    expect(nodeParts("aarch64-apple-darwin")).toEqual([
      "node/LICENSE",
      "node/node_modules/npm/bin/npx-cli.js",
      "node/node",
      "node/npx",
    ]);
    const installers = readFileSync(repo(".github/workflows/installers.yml"), "utf8");
    expect(installers).toContain("lite-bundle.json");
    const host = readFileSync(app("src-tauri/src/runner/lite.rs"), "utf8");
    expect(host).toContain('include_str!("../../../lite-bundle.json")');
  });
});

describe("the installers", () => {
  const text = () => readFileSync(repo(".github/workflows/installers.yml"), "utf8");

  it("make one for each kind of Mac, each with its own Node, and none for both", () => {
    const installers = text();
    expect(installers).not.toContain("universal");
    expect(installers).not.toContain("-verify_arch arm64 x86_64");
    for (const [name, triple, arch] of [
      ["macos-apple-silicon", "aarch64-apple-darwin", "arm64"],
      ["macos-intel", "x86_64-apple-darwin", "x86_64"],
    ]) {
      const entry = new RegExp(`- name: ${name}\\n((?: {12}.*\\n)+)`).exec(installers)?.[1] ?? "";
      expect(entry, name).toContain(`target: ${triple}`);
      expect(entry, name).toContain(`targets: ${triple}`);
      expect(entry, name).toContain(`arch: ${arch}`);
      expect(entry, name).toContain(`--target ${triple} --bundles dmg`);
      expect(entry, name).toContain(`target/${triple}/release/bundle/dmg/*.dmg`);
    }
    expect(installers).toContain(`name: tamma-flow-editor-${gha("matrix.name")}`);
  });

  it("bring no runner, check Node, and say how big each installer is", () => {
    const installers = text();
    for (const gone of ["RUNNER.USAGE", "COMMIT", ".program", "flow-runner"])
      expect(installers).not.toContain(gone);
    expect(installers).toContain("node.version");
    expect(installers).toContain('test "$(lipo -archs "$node/node")" = "$ARCH"');
    expect(installers.match(/GITHUB_STEP_SUMMARY/g)?.length).toBe(2);
  });

  it("take each action at a commit of its own", () => {
    const uses = [...text().matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    expect(uses).toHaveLength(6);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });
});

describe("the job that runs the real runner", () => {
  const job = () => {
    const ci = readFileSync(repo(".github/workflows/ci.yml"), "utf8");
    return /\n {2}lite-runner:\n([\s\S]*?)(?=\n {2}[\w-]+:\n|$)/.exec(ci)?.[1] ?? "";
  };

  it("takes each action at a commit of its own, and has a time limit", () => {
    const text = job();
    expect(text).toContain("runs-on:");
    const uses = [...text.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    expect(text).toMatch(/timeout-minutes: \d+/);
  });

  it("runs a release it names by its whole commit, unpacked as the editor keeps it", () => {
    const text = job();
    expect(text).toContain(`LITE_RELEASE: ${gha("matrix.release.commit")}\n`);
    expect(text).toContain('unpack --release "$LITE_RELEASE"');
    // A folder with a space in its path, as an app data folder on Windows can have.
    expect(text).toContain('--to "$RUNNER_TEMP/lite runner"');
    expect(text).toContain("FLOW_EDITOR_LITE_RELEASE=");
  });

  it("runs the release the flows name, which brings its wrangler, and an older one that gets it", () => {
    const text = job();
    // flow-runner-db3f458, with wrangler/ in every archive, run on the editor's Node with --node.
    expect(text).toMatch(
      /- commit: db3f458cf528c262adcd00e78d3bef94f92423a8\n\s+short: db3f458\n\s+wrangler: brings\n/,
    );
    // flow-runner-8caf437, older: the editor gets its wrangler first, once, as the page shows.
    expect(text).toMatch(
      /- commit: 8caf437077de09f30c3c34797c61b91f8dc4be0b\n\s+short: 8caf437\n\s+wrangler: gets\n/,
    );
    expect(text).toContain(
      `name: lite runner (${gha("matrix.os")}, ${gha("matrix.release.short")})`,
    );
    expect(text).toContain(`FLOW_EDITOR_LITE_WRANGLER: ${gha("matrix.release.wrangler")}`);
    expect(text).toContain('test -f "$at/wrangler/node_modules/wrangler/bin/wrangler.js"');
    expect(text).toContain('test ! -e "$at/wrangler"');
  });
});

describe("fetching Node for an installer", () => {
  it("names the systems a build is for: one at a time", () => {
    expect(systemsFor("x86_64-pc-windows-msvc")).toEqual(["x86_64-pc-windows-msvc"]);
    expect(systemsFor("aarch64-apple-darwin")).toEqual(["aarch64-apple-darwin"]);
    expect(() => systemsFor("universal-apple-darwin")).toThrow(/no Node/);
    expect(() => systemsFor("aarch64-pc-windows-msvc")).toThrow(/no Node/);
    expect(hostTarget("darwin", "arm64")).toBe("aarch64-apple-darwin");
    expect(hostTarget("darwin", "x64")).toBe("x86_64-apple-darwin");
    expect(hostTarget("win32", "x64")).toBe("x86_64-pc-windows-msvc");
    expect(hostTarget("linux", "x64")).toBe("x86_64-unknown-linux-gnu");
    expect(() => hostTarget("linux", "arm64")).toThrow(/no Node/);
  });

  it("puts only Node in the resources, as its installer for Windows lays it out", async () => {
    const triple = "x86_64-pc-windows-msvc";
    const nodes = { [triple]: nodeArchive(triple) };
    const io = from({}, nodes);
    const out = scratch();
    await fetchNode(pinOf(nodes), triple, out, io);
    expect(io.asked).toEqual([nodeUrlOf(NODE, triple)]);
    const resources = join(out, "lite-runner");
    const node = join(resources, "node");
    expect(readFileSync(join(node, "node.exe"), "utf8")).toBe(`node for ${triple}`);
    expect(readFileSync(join(node, "npx.cmd"), "utf8")).toBe("npx for Windows");
    expect(readFileSync(join(node, "node_modules/npm/bin/npx-cli.js"), "utf8")).toBe("npx");
    expect(readFileSync(join(node, "LICENSE"), "utf8")).toBe("Node's licence");
    expect(existsSync(join(node, "npm.cmd"))).toBe(false);
    for (const part of nodeParts(triple))
      expect(existsSync(join(resources, part)), part).toBe(true);
    expect(existsSync(join(resources, "COMMIT"))).toBe(false);
    expect(existsSync(join(out, "binaries"))).toBe(false);
  });

  it("gives a Mac only its own Node, with an npx beside it that runs npm's with that Node", async () => {
    const triple = "aarch64-apple-darwin";
    const nodes = { [triple]: nodeArchive(triple) };
    const out = scratch();
    await fetchNode(pinOf(nodes), triple, out, from({}, nodes));
    const node = join(out, "lite-runner", "node");
    expect(readFileSync(join(node, "node"), "utf8")).toContain(`node for ${triple}`);
    expect(readFileSync(join(node, "node"), "utf8")).not.toContain("x86_64-apple-darwin");
    expect(existsSync(join(node, "include"))).toBe(false);
    expect(existsSync(join(node, "bin"))).toBe(false);
    if (process.platform === "win32") return;
    for (const f of ["node", "npx"]) expect(statSync(join(node, f)).mode & 0o111, f).toBe(0o111);
    const npx = spawnSync(join(node, "npx"), ["--yes", "wrangler"], { encoding: "utf8" });
    expect(npx.stdout.trim()).toBe(
      `node for ${triple}: ${join(node, "node_modules/npm/bin/npx-cli.js")} --yes wrangler`,
    );
    const script = readFileSync(app("scripts/lite-runner.ts"), "utf8");
    expect(script).not.toContain("lipo");
    expect(script).not.toContain("universal");
  });

  it("refuses a Node whose checksum is not the pinned one, and puts nothing in place", async () => {
    const triple = "x86_64-pc-windows-msvc";
    const nodes = { [triple]: nodeArchive(triple) };
    const pin = pinOf(nodes);
    pin.node.archives[triple] = "0".repeat(64);
    const out = scratch();
    await expect(fetchNode(pin, triple, out, from({}, nodes))).rejects.toThrow(
      new RegExp(`node-v${NODE}-win-x64.zip has the SHA-256`),
    );
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });

  it("leaves Node that was in place before when the new one is refused", async () => {
    const triple = "x86_64-unknown-linux-gnu";
    const nodes = { [triple]: nodeArchive(triple) };
    const out = scratch();
    await fetchNode(pinOf(nodes), triple, out, from({}, nodes));
    const pin = pinOf(nodes);
    pin.node.archives[triple] = "0".repeat(64);
    await expect(fetchNode(pin, triple, out, from({}, nodes))).rejects.toThrow(/SHA-256/);
    expect(existsSync(join(out, "lite-runner", "node", "node"))).toBe(true);
  });
});

describe("unpacking a release for the test of the real runner", () => {
  const triple = "x86_64-pc-windows-msvc";

  it("checks it by its release's SHA256SUMS and its COMMIT, and puts the pinned Node in it", async () => {
    const archives = { [triple]: archive(triple) };
    const nodes = { [triple]: nodeArchive(triple) };
    const io = from(archives, nodes);
    const top = await unpackRelease(pinOf(nodes), COMMIT, triple, scratch(), io);
    expect(io.asked).toEqual([
      releaseUrlOf(COMMIT, "SHA256SUMS"),
      releaseUrlOf(COMMIT, archiveOf(triple)),
      nodeUrlOf(NODE, triple),
    ]);
    expect(releaseUrlOf(COMMIT, "SHA256SUMS")).toBe(
      "https://github.com/Tam-ma/tamma-brain/releases/download/flow-runner-abc1234/SHA256SUMS",
    );
    expect(readFileSync(join(top, "COMMIT"), "utf8").trim()).toBe(COMMIT);
    expect(readFileSync(join(top, "tamma-brain-flows.exe"), "utf8")).toBe(`program for ${triple}`);
    expect(readFileSync(join(top, "node", "node.exe"), "utf8")).toBe(`node for ${triple}`);
    expect(existsSync(join(top, "node", "npx.cmd"))).toBe(true);
  });

  it("refuses an archive that is not the one its release lists, or of another commit", async () => {
    const nodes = { [triple]: nodeArchive(triple) };
    const archives = { [triple]: archive(triple) };
    const wrong = from(archives, nodes, sumsOf({ [triple]: new Uint8Array([1]) }));
    await expect(unpackRelease(pinOf(nodes), COMMIT, triple, scratch(), wrong)).rejects.toThrow(
      /SHA-256/,
    );
    const none = from(archives, nodes, sumsOf({}));
    await expect(unpackRelease(pinOf(nodes), COMMIT, triple, scratch(), none)).rejects.toThrow(
      /SHA256SUMS has no/,
    );
    const other = { [triple]: archive(triple, { commit: "f".repeat(40) }) };
    await expect(
      unpackRelease(pinOf(nodes), COMMIT, triple, scratch(), from(other, nodes)),
    ).rejects.toThrow(/ffffffff/);
    await expect(
      unpackRelease(pinOf(nodes), "abc1234", triple, scratch(), from(archives, nodes)),
    ).rejects.toThrow(/whole commit/);
  });
});

describe("a zip", () => {
  it("is read whole, stored and deflated, with its folders", () => {
    const files = unzip(zip({ "a/one.txt": "one", "a/b/two.txt": "two ".repeat(100) }));
    expect([...files.keys()]).toEqual(["a/one.txt", "a/b/two.txt"]);
    expect(new TextDecoder().decode(files.get("a/b/two.txt"))).toBe("two ".repeat(100));
    expect(() => unzip(new Uint8Array(10))).toThrow(/zip/);
  });
});
