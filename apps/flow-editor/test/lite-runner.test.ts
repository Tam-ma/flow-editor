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
  archivesFor,
  bundleParts,
  fetchRunner,
  hostTarget,
  nodeArchiveOf,
  nodePinFrom,
  nodeUrlOf,
  type Pin,
  pinFrom,
  readPin,
  SYSTEMS,
  unpackRunner,
  unzip,
  urlOf,
} from "../scripts/lite-runner.ts";

/** Lite's runner that the installers bring: where it is pinned, and how it is put in place. */

const app = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const repo = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));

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

const pinOf = (
  archives: Record<string, Uint8Array>,
  nodes: Record<string, Uint8Array> = {},
  commit = COMMIT,
): Pin => ({
  repository: "Tam-ma/tamma-brain",
  release: `flow-runner-${commit.slice(0, 7)}`,
  commit,
  archives: Object.fromEntries(SYSTEMS.map((s) => [s, sha(archives[s] ?? s)])),
  node: {
    version: NODE,
    archives: Object.fromEntries(SYSTEMS.map((s) => [s, sha(nodes[s] ?? s)])),
  },
});

/** Downloads from `archives` and `nodes` by name; notes each address asked for. */
const from = (archives: Record<string, Uint8Array>, nodes: Record<string, Uint8Array> = {}) => {
  const asked: string[] = [];
  return {
    asked,
    download: async (url: string) => {
      asked.push(url);
      const runner = SYSTEMS.find((s) => url.endsWith(`/${archiveOf(s)}`));
      const node = SYSTEMS.find((s) => url === nodeUrlOf(NODE, s));
      const bytes = (runner && archives[runner]) || (node && nodes[node]);
      if (!bytes) throw new Error(`no ${url}`);
      return bytes;
    },
  };
};

/** Both archives of each system, and a pin of them. */
const both = (...systems: string[]) => {
  const archives = Object.fromEntries(systems.map((s) => [s, archive(s)]));
  const nodes = Object.fromEntries(systems.map((s) => [s, nodeArchive(s)]));
  return { archives, nodes, pin: pinOf(archives, nodes), io: from(archives, nodes) };
};

describe("the pin", () => {
  it("names one release, its commit and a checksum for every system it is built for", () => {
    const pin = readPin(readFileSync(app("lite-runner.json"), "utf8"));
    expect(pin.repository).toBe("Tam-ma/tamma-brain");
    expect(pin.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(pin.release).toBe(`flow-runner-${pin.commit.slice(0, 7)}`);
    expect(Object.keys(pin.archives).sort()).toEqual([...SYSTEMS].sort());
    for (const hash of Object.values(pin.archives)) expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(urlOf(pin, "x86_64-pc-windows-msvc")).toBe(
      `https://github.com/Tam-ma/tamma-brain/releases/download/${pin.release}/tamma-flow-runner-x86_64-pc-windows-msvc.tar.gz`,
    );
  });

  it("names the Node the runner gets, new enough for it, with a checksum for every system", () => {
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

  it("refuses one that is not whole, or whose release is of another commit", () => {
    const good = pinOf({});
    const bad = (change: object) => () => readPin(JSON.stringify({ ...good, ...change }));
    expect(bad({})).not.toThrow();
    expect(bad({ release: "flow-runner-1234567" })).toThrow(/commit/);
    expect(bad({ commit: "abc1234" })).toThrow(/commit/);
    expect(bad({ archives: { "aarch64-apple-darwin": "00" } })).toThrow(/x86_64-apple-darwin/);
    const short = { ...good.archives, "x86_64-pc-windows-msvc": "f".repeat(63) };
    expect(bad({ archives: short })).toThrow(/x86_64-pc-windows-msvc/);
    const node = (change: object) => bad({ node: { ...good.node, ...change } });
    expect(bad({ node: undefined })).toThrow(/Node/);
    expect(node({ version: "22.11.0" })).toThrow(/22\.12/);
    expect(node({ version: "v24.1.0" })).toThrow(/Node/);
    expect(node({ version: "22.12.0" })).not.toThrow();
    expect(node({ archives: { ...good.node.archives, "aarch64-apple-darwin": "" } })).toThrow(
      /Node.*aarch64-apple-darwin/,
    );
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

  it("is made from a release's SHA256SUMS, and refuses sums that leave a system out", () => {
    const sums = SYSTEMS.map((s, i) => `${String(i).repeat(64)}  ${archiveOf(s)}`).join("\n");
    // The Node pinned before stays.
    const { node } = pinOf({});
    const pin = pinFrom("flow-runner-abc1234", COMMIT, `${sums}\n`, node);
    expect(pin.archives["x86_64-apple-darwin"]).toBe("1".repeat(64));
    expect(pin.node).toEqual(node);
    expect(pin).toEqual(readPin(JSON.stringify(pin)));
    const lacking = sums.split("\n").slice(1).join("\n");
    const of = (release: string, sums: string) => () => pinFrom(release, COMMIT, sums, node);
    expect(of("flow-runner-abc1234", lacking)).toThrow(/aarch64-apple-darwin/);
    expect(of("flow-runner-1111111", sums)).toThrow(/commit/);
    expect(of("flow-runner-abc1234", `${sums}\nnot a line`)).toThrow(/line/);
  });

  it("is the only place the release is named: the builds take it from there", () => {
    const pin = readPin(readFileSync(app("lite-runner.json"), "utf8"));
    const builds = [
      ".github/workflows/installers.yml",
      ".github/workflows/ci.yml",
      "apps/flow-editor/src-tauri/tauri.lite-runner.conf.json",
    ].map((f) => readFileSync(repo(f), "utf8"));
    for (const text of builds) {
      expect(text).not.toContain("flow-runner-");
      expect(text).not.toContain(pin.commit.slice(0, 7));
      expect(text).not.toContain(pin.node.version);
      expect(text).not.toContain("nodejs.org");
    }
    expect(builds[0]).toContain("scripts/lite-runner.ts fetch");
    expect(builds[0]).toContain("--config src-tauri/tauri.lite-runner.conf.json");
    const overlay = JSON.parse(builds[2] ?? "");
    expect(overlay.bundle.externalBin).toEqual(["binaries/tamma-brain-flows"]);
    expect(overlay.bundle.resources).toEqual({ "lite-runner/": "lite-runner/" });
    const ignored = readFileSync(app("src-tauri/.gitignore"), "utf8");
    for (const dir of ["/binaries/", "/lite-runner/"]) expect(ignored).toContain(dir);
  });
});

describe("the parts of the bundle", () => {
  it("are one list, which the fetch, the installers and the editor all check", () => {
    const manifest = JSON.parse(readFileSync(app("lite-bundle.json"), "utf8"));
    expect(manifest.program).toBe("tamma-brain-flows");
    expect(bundleParts("x86_64-pc-windows-msvc")).toEqual(
      expect.arrayContaining(["lite-worker/worker/shim.mjs", "node/node.exe", "node/npx.cmd"]),
    );
    expect(bundleParts("aarch64-apple-darwin")).toEqual(
      expect.arrayContaining(["COMMIT", "lite-worker/index.js", "node/node", "node/npx"]),
    );
    const installers = readFileSync(repo(".github/workflows/installers.yml"), "utf8");
    expect(installers).toContain("lite-bundle.json");
    expect(installers).not.toContain("shim.mjs");
    const host = readFileSync(app("src-tauri/src/runner/lite.rs"), "utf8");
    expect(host).toContain('include_str!("../../../lite-bundle.json")');
  });
});

describe("the job that runs the real runner", () => {
  it("takes each action at a commit of its own, and has a time limit", () => {
    const ci = readFileSync(repo(".github/workflows/ci.yml"), "utf8");
    const job = /\n {2}lite-runner:\n([\s\S]*?)(?=\n {2}[\w-]+:\n|$)/.exec(ci)?.[1] ?? "";
    expect(job).toContain("runs-on:");
    const uses = [...job.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    expect(job).toMatch(/timeout-minutes: \d+/);
  });
});

describe("fetching the runner", () => {
  it("names the systems a build is for", () => {
    expect(archivesFor("universal-apple-darwin")).toEqual([
      "aarch64-apple-darwin",
      "x86_64-apple-darwin",
    ]);
    expect(archivesFor("x86_64-pc-windows-msvc")).toEqual(["x86_64-pc-windows-msvc"]);
    expect(() => archivesFor("aarch64-pc-windows-msvc")).toThrow(/no runner/);
    expect(hostTarget("darwin", "arm64")).toBe("aarch64-apple-darwin");
    expect(hostTarget("darwin", "x64")).toBe("x86_64-apple-darwin");
    expect(hostTarget("win32", "x64")).toBe("x86_64-pc-windows-msvc");
    expect(hostTarget("linux", "x64")).toBe("x86_64-unknown-linux-gnu");
    expect(() => hostTarget("linux", "arm64")).toThrow(/no runner/);
  });

  it("puts the program where Tauri takes it from, and the Worker, COMMIT and Node in the resources", async () => {
    const triple = "x86_64-pc-windows-msvc";
    const { pin, io } = both(triple);
    const out = scratch();
    await fetchRunner(pin, triple, out, io);
    expect(io.asked).toEqual([urlOf(pin, triple), nodeUrlOf(NODE, triple)]);
    const program = join(out, "binaries", `tamma-brain-flows-${triple}.exe`);
    expect(readFileSync(program, "utf8")).toBe(`program for ${triple}`);
    const resources = join(out, "lite-runner");
    expect(readFileSync(join(resources, "COMMIT"), "utf8").trim()).toBe(COMMIT);
    for (const f of ["index.js", "package.json", "worker/shim.mjs"])
      expect(existsSync(join(resources, "lite-worker", f)), f).toBe(true);
    // Node as its installer for Windows lays it out, with only what npx needs.
    const node = join(resources, "node");
    expect(readFileSync(join(node, "node.exe"), "utf8")).toBe(`node for ${triple}`);
    expect(readFileSync(join(node, "npx.cmd"), "utf8")).toBe("npx for Windows");
    expect(readFileSync(join(node, "node_modules/npm/bin/npx-cli.js"), "utf8")).toBe("npx");
    expect(readFileSync(join(node, "LICENSE"), "utf8")).toBe("Node's licence");
    expect(existsSync(join(node, "npm.cmd"))).toBe(false);
    for (const part of bundleParts(triple))
      expect(existsSync(join(resources, part)), part).toBe(true);
  });

  it("refuses a release that lacks a part the editor needs, and puts nothing in place", async () => {
    const triple = "x86_64-unknown-linux-gnu";
    const dir = scratch();
    const top = join(dir, `tamma-flow-runner-${triple}`);
    mkdirSync(join(top, "lite-worker"), { recursive: true });
    writeFileSync(join(top, "tamma-brain-flows"), "program");
    writeFileSync(join(top, "COMMIT"), `${COMMIT}\n`);
    writeFileSync(join(top, "lite-worker", "index.js"), "");
    writeFileSync(join(top, "lite-worker", "package.json"), "{}");
    const made = spawnSync("tar", ["-czf", "a.tar.gz", `tamma-flow-runner-${triple}`], {
      cwd: dir,
    });
    expect(made.status).toBe(0);
    const archives = { [triple]: new Uint8Array(readFileSync(join(dir, "a.tar.gz"))) };
    const nodes = { [triple]: nodeArchive(triple) };
    const out = scratch();
    await expect(
      fetchRunner(pinOf(archives, nodes), triple, out, from(archives, nodes)),
    ).rejects.toThrow(/shim\.mjs/);
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });

  it("gives a Mac or Linux build Node with an npx beside it that runs npm's with that Node", async () => {
    const triple = "x86_64-unknown-linux-gnu";
    const { pin, io } = both(triple);
    const out = scratch();
    await fetchRunner(pin, triple, out, io);
    const node = join(out, "lite-runner", "node");
    expect(readFileSync(join(node, "node_modules/npm/bin/npx-cli.js"), "utf8")).toBe("npx");
    expect(readFileSync(join(node, "LICENSE"), "utf8")).toBe("Node's licence");
    expect(existsSync(join(node, "include"))).toBe(false);
    expect(existsSync(join(node, "bin"))).toBe(false);
    if (process.platform === "win32") return;
    for (const f of ["node", "npx"]) expect(statSync(join(node, f)).mode & 0o111, f).toBe(0o111);
    const npx = spawnSync(join(node, "npx"), ["--yes", "wrangler"], { encoding: "utf8" });
    expect(npx.stdout.trim()).toBe(
      `node for ${triple}: ${join(node, "node_modules/npm/bin/npx-cli.js")} --yes wrangler`,
    );
  });

  it("refuses an archive whose checksum is not the pinned one, and puts nothing in place", async () => {
    const triple = "x86_64-unknown-linux-gnu";
    const { pin, io } = both(triple);
    pin.archives[triple] = "0".repeat(64);
    const out = scratch();
    await expect(fetchRunner(pin, triple, out, io)).rejects.toThrow(/SHA-256/);
    expect(existsSync(join(out, "binaries"))).toBe(false);
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });

  it("refuses a Node whose checksum is not the pinned one, and puts nothing in place", async () => {
    const triple = "x86_64-pc-windows-msvc";
    const { pin, io } = both(triple);
    pin.node.archives[triple] = "0".repeat(64);
    const out = scratch();
    await expect(fetchRunner(pin, triple, out, io)).rejects.toThrow(
      new RegExp(`node-v${NODE}-win-x64.zip has the SHA-256`),
    );
    expect(existsSync(join(out, "binaries"))).toBe(false);
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });

  it("refuses an archive of another commit than the pinned one", async () => {
    const triple = "x86_64-unknown-linux-gnu";
    const archives = { [triple]: archive(triple, { commit: "f".repeat(40) }) };
    const nodes = { [triple]: nodeArchive(triple) };
    const out = scratch();
    await expect(
      fetchRunner(pinOf(archives, nodes), triple, out, from(archives, nodes)),
    ).rejects.toThrow(/ffffffff/);
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });

  it("gives a universal Mac build both programs and one made of the two, and so of Node", async () => {
    const [arm, intel] = ["aarch64-apple-darwin", "x86_64-apple-darwin"] as const;
    const { pin, io } = both(arm, intel);
    const out = scratch();
    const merged: string[][] = [];
    const merge = (parts: string[], to: string) => {
      merged.push(parts);
      writeFileSync(to, parts.map((p) => readFileSync(p, "utf8")).join("+"));
    };
    await fetchRunner(pin, "universal-apple-darwin", out, { ...io, merge });
    const at = (t: string) => join(out, "binaries", `tamma-brain-flows-${t}`);
    expect(readFileSync(at(arm), "utf8")).toBe(`program for ${arm}`);
    expect(readFileSync(at(intel), "utf8")).toBe(`program for ${intel}`);
    expect(readFileSync(at("universal-apple-darwin"), "utf8")).toBe(
      `program for ${arm}+program for ${intel}`,
    );
    expect(merged[0]).toEqual([at(arm), at(intel)]);
    const node = readFileSync(join(out, "lite-runner", "node", "node"), "utf8");
    expect(node).toContain(`node for ${arm}`);
    expect(node).toContain(`+#!/bin/sh`);
    expect(node).toContain(`node for ${intel}`);
    expect(merged).toHaveLength(2);
  });

  it("refuses two Mac archives whose Workers differ", async () => {
    const [arm, intel] = ["aarch64-apple-darwin", "x86_64-apple-darwin"] as const;
    const archives = { [arm]: archive(arm), [intel]: archive(intel, { worker: "other" }) };
    const nodes = { [arm]: nodeArchive(arm), [intel]: nodeArchive(intel) };
    const out = scratch();
    const io = { ...from(archives, nodes), merge: () => {} };
    await expect(
      fetchRunner(pinOf(archives, nodes), "universal-apple-darwin", out, io),
    ).rejects.toThrow(/Worker/);
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });

  it("refuses two Mac archives of Node whose npm differs", async () => {
    const [arm, intel] = ["aarch64-apple-darwin", "x86_64-apple-darwin"] as const;
    const archives = { [arm]: archive(arm), [intel]: archive(intel) };
    const nodes = { [arm]: nodeArchive(arm), [intel]: nodeArchive(intel, { npm: "other" }) };
    const out = scratch();
    const io = { ...from(archives, nodes), merge: () => {} };
    await expect(
      fetchRunner(pinOf(archives, nodes), "universal-apple-darwin", out, io),
    ).rejects.toThrow(/npm/);
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });

  it("unpacks a release for the test of the real runner with its Node in it", async () => {
    const triple = "x86_64-pc-windows-msvc";
    const { pin, io } = both(triple);
    const top = await unpackRunner(pin, triple, scratch(), io);
    expect(readFileSync(join(top, "COMMIT"), "utf8").trim()).toBe(COMMIT);
    expect(readFileSync(join(top, "node", "node.exe"), "utf8")).toBe(`node for ${triple}`);
    expect(existsSync(join(top, "node", "npx.cmd"))).toBe(true);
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
