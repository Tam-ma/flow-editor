import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ASSETS,
  feed,
  INSTALLERS,
  mismatches,
  versionOf,
  versions,
} from "../scripts/release-manifest.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A folder of made-up assets, each signed unless left out. */
function assets(unsigned: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "fe-release-"));
  dirs.push(dir);
  for (const name of new Set([...Object.values(ASSETS), ...INSTALLERS])) {
    writeFileSync(join(dir, name), "made-up bytes");
    if (!unsigned.includes(name)) writeFileSync(join(dir, `${name}.sig`), `sig of ${name}\n`);
  }
  return dir;
}

describe("the tag", () => {
  it("is v and a version", () => {
    expect(versionOf("v0.2.0")).toBe("0.2.0");
    for (const bad of ["0.2.0", "v0.2", "v0.2.0-rc.1", "v01.2.3", "release"])
      expect(() => versionOf(bad)).toThrow(/v<major>.<minor>.<patch>/);
  });

  it("must be the version of every file that has one", () => {
    const found = versions(ROOT);
    const version = found["apps/flow-editor/src-tauri/tauri.conf.json"]!;
    expect(Object.values(found)).toEqual([version, version, version]);
    expect(mismatches(`v${version}`, found)).toEqual([]);
    expect(mismatches("v9.9.9", { "a.json": "0.1.0" })).toEqual([
      "a.json has version 0.1.0, the tag v9.9.9 says 9.9.9",
    ]);
  });
});

describe("latest.json", () => {
  it("names each platform's signed asset on the release of the tag", () => {
    const out = feed(assets(), "v0.2.0", "\nMade-up notes.\n", new Date("2026-01-02T03:04:05Z"));
    expect(out).toEqual({
      version: "0.2.0",
      notes: "Made-up notes.",
      pub_date: "2026-01-02T03:04:05.000Z",
      platforms: {
        "darwin-aarch64": {
          signature: "sig of TammaFlowEditor-macos-arm64.app.tar.gz",
          url: "https://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/TammaFlowEditor-macos-arm64.app.tar.gz",
        },
        "darwin-x86_64": {
          signature: "sig of TammaFlowEditor-macos-x64.app.tar.gz",
          url: "https://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/TammaFlowEditor-macos-x64.app.tar.gz",
        },
        "windows-x86_64": {
          signature: "sig of TammaFlowEditor-windows-x64-setup.exe",
          url: "https://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/TammaFlowEditor-windows-x64-setup.exe",
        },
      },
    });
  });

  it("is refused when an update is not signed, and says why", () => {
    expect(() => feed(assets(["TammaFlowEditor-windows-x64-setup.exe"]), "v0.2.0", "")).toThrow(
      "TammaFlowEditor-windows-x64-setup.exe.sig is missing or empty: was TAURI_SIGNING_PRIVATE_KEY set for the build?",
    );
  });

  it("is refused when an installer is missing", () => {
    for (const dmg of ["TammaFlowEditor-macos-arm64.dmg", "TammaFlowEditor-macos-x64.dmg"]) {
      const dir = assets();
      rmSync(join(dir, dmg));
      expect(() => feed(dir, "v0.2.0", "")).toThrow(`${dmg} is missing`);
    }
  });

  it("gives each kind of Mac its own update, never the other's", () => {
    const dir = assets();
    rmSync(join(dir, "TammaFlowEditor-macos-x64.app.tar.gz"));
    expect(() => feed(dir, "v0.2.0", "")).toThrow(
      "TammaFlowEditor-macos-x64.app.tar.gz is missing or empty (darwin-x86_64)",
    );
    expect(new Set(Object.values(ASSETS)).size).toBe(Object.keys(ASSETS).length);
  });
});
