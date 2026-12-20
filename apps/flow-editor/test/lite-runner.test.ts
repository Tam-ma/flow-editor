import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  archiveOf,
  archivesFor,
  fetchRunner,
  hostTarget,
  type Pin,
  pinFrom,
  readPin,
  SYSTEMS,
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

const pinOf = (archives: Record<string, Uint8Array>, commit = COMMIT): Pin => ({
  repository: "Tam-ma/tamma-brain",
  release: `flow-runner-${commit.slice(0, 7)}`,
  commit,
  archives: Object.fromEntries(SYSTEMS.map((s) => [s, sha(archives[s] ?? s)])),
});

/** Downloads from `archives` by name; notes each address asked for. */
const from = (archives: Record<string, Uint8Array>) => {
  const asked: string[] = [];
  return {
    asked,
    download: async (url: string) => {
      asked.push(url);
      const name = SYSTEMS.find((s) => url.endsWith(`/${archiveOf(s)}`));
      const bytes = name && archives[name];
      if (!bytes) throw new Error(`no ${url}`);
      return bytes;
    },
  };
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

  it("refuses one that is not whole, or whose release is of another commit", () => {
    const good = pinOf({});
    const bad = (change: object) => () => readPin(JSON.stringify({ ...good, ...change }));
    expect(bad({})).not.toThrow();
    expect(bad({ release: "flow-runner-1234567" })).toThrow(/commit/);
    expect(bad({ commit: "abc1234" })).toThrow(/commit/);
    expect(bad({ archives: { "aarch64-apple-darwin": "00" } })).toThrow(/x86_64-apple-darwin/);
    const short = { ...good.archives, "x86_64-pc-windows-msvc": "f".repeat(63) };
    expect(bad({ archives: short })).toThrow(/x86_64-pc-windows-msvc/);
  });

  it("is made from a release's SHA256SUMS, and refuses sums that leave a system out", () => {
    const sums = SYSTEMS.map((s, i) => `${String(i).repeat(64)}  ${archiveOf(s)}`).join("\n");
    const pin = pinFrom("flow-runner-abc1234", COMMIT, `${sums}\n`);
    expect(pin.archives["x86_64-apple-darwin"]).toBe("1".repeat(64));
    expect(pin).toEqual(readPin(JSON.stringify(pin)));
    const lacking = sums.split("\n").slice(1).join("\n");
    expect(() => pinFrom("flow-runner-abc1234", COMMIT, lacking)).toThrow(/aarch64-apple-darwin/);
    expect(() => pinFrom("flow-runner-1111111", COMMIT, sums)).toThrow(/commit/);
    expect(() => pinFrom("flow-runner-abc1234", COMMIT, `${sums}\nnot a line`)).toThrow(/line/);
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

  it("puts the program where Tauri takes it from, and the Worker and COMMIT in the resources", async () => {
    const triple = "x86_64-pc-windows-msvc";
    const archives = { [triple]: archive(triple) };
    const out = scratch();
    const io = from(archives);
    await fetchRunner(pinOf(archives), triple, out, io);
    expect(io.asked).toEqual([urlOf(pinOf(archives), triple)]);
    const program = join(out, "binaries", `tamma-brain-flows-${triple}.exe`);
    expect(readFileSync(program, "utf8")).toBe(`program for ${triple}`);
    expect(readFileSync(join(out, "lite-runner", "COMMIT"), "utf8").trim()).toBe(COMMIT);
    for (const f of ["index.js", "package.json", "worker/shim.mjs"])
      expect(existsSync(join(out, "lite-runner", "lite-worker", f)), f).toBe(true);
  });

  it("refuses an archive whose checksum is not the pinned one, and puts nothing in place", async () => {
    const triple = "x86_64-unknown-linux-gnu";
    const archives = { [triple]: archive(triple) };
    const pin = pinOf(archives);
    pin.archives[triple] = "0".repeat(64);
    const out = scratch();
    await expect(fetchRunner(pin, triple, out, from(archives))).rejects.toThrow(/SHA-256/);
    expect(existsSync(join(out, "binaries"))).toBe(false);
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });

  it("refuses an archive of another commit than the pinned one", async () => {
    const triple = "x86_64-unknown-linux-gnu";
    const archives = { [triple]: archive(triple, { commit: "f".repeat(40) }) };
    const out = scratch();
    await expect(fetchRunner(pinOf(archives), triple, out, from(archives))).rejects.toThrow(
      /ffffffff/,
    );
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });

  it("gives a universal Mac build both programs and one made of the two", async () => {
    const [arm, intel] = ["aarch64-apple-darwin", "x86_64-apple-darwin"] as const;
    const archives = { [arm]: archive(arm), [intel]: archive(intel) };
    const out = scratch();
    const merged: string[][] = [];
    const merge = (parts: string[], to: string) => {
      merged.push(parts);
      writeFileSync(to, parts.map((p) => readFileSync(p, "utf8")).join("+"));
    };
    await fetchRunner(pinOf(archives), "universal-apple-darwin", out, {
      ...from(archives),
      merge,
    });
    const at = (t: string) => join(out, "binaries", `tamma-brain-flows-${t}`);
    expect(readFileSync(at(arm), "utf8")).toBe(`program for ${arm}`);
    expect(readFileSync(at(intel), "utf8")).toBe(`program for ${intel}`);
    expect(readFileSync(at("universal-apple-darwin"), "utf8")).toBe(
      `program for ${arm}+program for ${intel}`,
    );
    expect(merged).toEqual([[at(arm), at(intel)]]);
  });

  it("refuses two Mac archives whose Workers differ", async () => {
    const [arm, intel] = ["aarch64-apple-darwin", "x86_64-apple-darwin"] as const;
    const archives = { [arm]: archive(arm), [intel]: archive(intel, { worker: "other" }) };
    const out = scratch();
    const io = { ...from(archives), merge: () => {} };
    await expect(fetchRunner(pinOf(archives), "universal-apple-darwin", out, io)).rejects.toThrow(
      /Worker/,
    );
    expect(existsSync(join(out, "lite-runner"))).toBe(false);
  });
});
