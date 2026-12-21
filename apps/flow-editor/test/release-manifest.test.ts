import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ASSETS,
  checkRelease,
  feed,
  INSTALLERS,
  marksLatest,
  mismatches,
  newer,
  publicKey,
  RELEASE_FILES,
  sums,
  verifySignature,
  versionOf,
  versions,
} from "../scripts/release-manifest.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A throwaway minisign key, as the Tauri signer makes them, and the updater's form of its public key. */
function throwaway(id = randomBytes(8)) {
  const { privateKey, publicKey: pub } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(pub.export({ format: "jwk" }).x!, "base64url");
  const text = `untrusted comment: minisign public key: ${Buffer.from(id).reverse().toString("hex").toUpperCase()}\n${Buffer.concat([Buffer.from("Ed"), id, raw]).toString("base64")}\n`;
  return { id, privateKey, pub: Buffer.from(text).toString("base64") };
}
type Key = ReturnType<typeof throwaway>;

/** A `.sig` as `tauri signer sign` writes it: prehashed Ed25519, and the global signature. */
function signed(bytes: Buffer | string, key: { id: Buffer; privateKey: KeyObject }, file = "f") {
  const hash = createHash("blake2b512").update(bytes).digest();
  const sig = sign(null, hash, key.privateKey);
  const trusted = `timestamp:1767225600\tfile:${file}`;
  const global = sign(null, Buffer.concat([sig, Buffer.from(trusted)]), key.privateKey);
  const text = [
    "untrusted comment: signature from tauri secret key",
    Buffer.concat([Buffer.from("ED"), key.id, sig]).toString("base64"),
    `trusted comment: ${trusted}`,
    global.toString("base64"),
    "",
  ].join("\n");
  return Buffer.from(text).toString("base64");
}

const KEY = throwaway();

/** A folder of made-up assets, each signed with `key` unless left out. */
function assets(unsigned: string[] = [], key: Key = KEY) {
  const dir = mkdtempSync(join(tmpdir(), "fe-release-"));
  dirs.push(dir);
  for (const name of new Set([...Object.values(ASSETS), ...INSTALLERS])) {
    writeFileSync(join(dir, name), `made-up bytes of ${name}`);
    if (!unsigned.includes(name) && Object.values(ASSETS).includes(name))
      writeFileSync(join(dir, `${name}.sig`), signed(`made-up bytes of ${name}`, key, name));
  }
  return dir;
}

/** A folder as the release workflow publishes it: the assets, latest.json and the sums. */
function release(key: Key = KEY, tag = "v0.2.0") {
  const dir = assets([], key);
  writeFileSync(
    join(dir, "latest.json"),
    JSON.stringify(feed(dir, tag, "Made-up notes.", key.pub)),
  );
  writeFileSync(join(dir, "SHA256SUMS.txt"), sums(dir));
  return dir;
}

const FIXTURE = fileURLToPath(new URL("fixtures/release-signing/", import.meta.url));
const fixture = (name: string) => readFileSync(join(FIXTURE, name));

describe("an update's signature", () => {
  it("is checked as the updater checks it, against a key the Tauri signer made", () => {
    const pub = fixture("throwaway.pub").toString().trim();
    expect(publicKey(pub).id).toBe("194DBA5DF73C1201");
    expect(() =>
      verifySignature(
        fixture("made-up-update.bin"),
        fixture("made-up-update.bin.sig").toString(),
        pub,
      ),
    ).not.toThrow();
  });

  it("is refused when a byte of the update is altered", () => {
    const bytes = Buffer.from(fixture("made-up-update.bin"));
    bytes[0] = bytes[0]! ^ 1;
    expect(() =>
      verifySignature(
        bytes,
        fixture("made-up-update.bin.sig").toString(),
        fixture("throwaway.pub").toString(),
      ),
    ).toThrow("the signature does not match the file");
  });

  it("is refused when it is another file's", () => {
    expect(() => verifySignature("the update", signed("another update", KEY), KEY.pub)).toThrow(
      "the signature does not match the file",
    );
  });

  it("is refused when made with another key, even one that says it is ours", () => {
    expect(() => verifySignature("the update", signed("the update", throwaway()), KEY.pub)).toThrow(
      /made with key [0-9A-F]{16}, and the editor trusts [0-9A-F]{16}/,
    );
    const forger = throwaway(KEY.id);
    expect(() => verifySignature("the update", signed("the update", forger), KEY.pub)).toThrow(
      "the signature does not match the file",
    );
  });

  it("is refused when its trusted comment was changed", () => {
    const text = Buffer.from(signed("the update", KEY), "base64").toString();
    const changed = Buffer.from(text.replace("file:f", "file:g")).toString("base64");
    expect(() => verifySignature("the update", changed, KEY.pub)).toThrow(
      "the signature's trusted comment was changed",
    );
  });

  it("is refused when it is no signature at all", () => {
    expect(() => verifySignature("the update", "sig of the update", KEY.pub)).toThrow(
      "is no minisign signature",
    );
  });

  it("is checked against the key the editor's updater trusts", () => {
    const conf = JSON.parse(
      readFileSync(join(ROOT, "apps/flow-editor/src-tauri/tauri.conf.json"), "utf8"),
    );
    // The key made for the first release (rotated before it, on 2026-12-21); its private half is a
    // secret of the `release` environment alone.
    expect(publicKey(conf.plugins.updater.pubkey).id).toBe("68FF85E687F40529");
  });
});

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
    const dir = assets();
    const sig = (name: string) => readFileSync(join(dir, `${name}.sig`), "utf8");
    const out = feed(
      dir,
      "v0.2.0",
      "\nMade-up notes.\n",
      KEY.pub,
      new Date("2026-01-02T03:04:05Z"),
    );
    expect(out).toEqual({
      version: "0.2.0",
      notes: "Made-up notes.",
      pub_date: "2026-01-02T03:04:05.000Z",
      platforms: {
        "darwin-aarch64": {
          signature: sig("TammaFlowEditor-macos-arm64.app.tar.gz"),
          url: "https://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/TammaFlowEditor-macos-arm64.app.tar.gz",
        },
        "darwin-x86_64": {
          signature: sig("TammaFlowEditor-macos-x64.app.tar.gz"),
          url: "https://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/TammaFlowEditor-macos-x64.app.tar.gz",
        },
        "windows-x86_64": {
          signature: sig("TammaFlowEditor-windows-x64-setup.exe"),
          url: "https://github.com/Tam-ma/flow-editor/releases/download/v0.2.0/TammaFlowEditor-windows-x64-setup.exe",
        },
      },
    });
  });

  it("is refused when an update is not signed, and says why", () => {
    expect(() =>
      feed(assets(["TammaFlowEditor-windows-x64-setup.exe"]), "v0.2.0", "", KEY.pub),
    ).toThrow(
      "TammaFlowEditor-windows-x64-setup.exe.sig is missing or empty: was TAURI_SIGNING_PRIVATE_KEY set for the build?",
    );
  });

  it("is refused when an update was signed with a key the editor does not trust", () => {
    expect(() => feed(assets([], throwaway()), "v0.2.0", "", KEY.pub)).toThrow(
      /TammaFlowEditor-macos-arm64\.app\.tar\.gz: the signature was made with key/,
    );
  });

  it("is refused when an update was changed after it was signed", () => {
    const dir = assets();
    writeFileSync(join(dir, "TammaFlowEditor-windows-x64-setup.exe"), "other bytes");
    expect(() => feed(dir, "v0.2.0", "", KEY.pub)).toThrow(
      "TammaFlowEditor-windows-x64-setup.exe: the signature does not match the file",
    );
  });

  it("is refused when an installer is missing", () => {
    for (const dmg of ["TammaFlowEditor-macos-arm64.dmg", "TammaFlowEditor-macos-x64.dmg"]) {
      const dir = assets();
      rmSync(join(dir, dmg));
      expect(() => feed(dir, "v0.2.0", "", KEY.pub)).toThrow(`${dmg} is missing`);
    }
  });

  it("gives each kind of Mac its own update, never the other's", () => {
    const dir = assets();
    rmSync(join(dir, "TammaFlowEditor-macos-x64.app.tar.gz"));
    expect(() => feed(dir, "v0.2.0", "", KEY.pub)).toThrow(
      "TammaFlowEditor-macos-x64.app.tar.gz is missing or empty (darwin-x86_64)",
    );
    expect(new Set(Object.values(ASSETS)).size).toBe(Object.keys(ASSETS).length);
  });
});

describe("the release as uploaded", () => {
  it("is every file, each as summed and each update as signed", () => {
    const dir = release();
    expect(checkRelease(dir, "v0.2.0", KEY.pub)).toEqual([...RELEASE_FILES].sort());
    expect(readFileSync(join(dir, "SHA256SUMS.txt"), "utf8").split("\n")[0]).toMatch(
      /^[0-9a-f]{64} {2}\S/,
    );
  });

  it("is refused when a file is missing, or one is there that it does not list", () => {
    const missing = release();
    rmSync(join(missing, "TammaFlowEditor-macos-x64.dmg"));
    expect(() => checkRelease(missing, "v0.2.0", KEY.pub)).toThrow(
      "missing from the release: TammaFlowEditor-macos-x64.dmg",
    );
    const extra = release();
    writeFileSync(join(extra, "notes.md"), "made-up");
    expect(() => checkRelease(extra, "v0.2.0", KEY.pub)).toThrow("not part of a release: notes.md");
  });

  it("is refused when a file is not what was summed", () => {
    const dir = release();
    writeFileSync(join(dir, "TammaFlowEditor-macos-arm64.dmg"), "other bytes");
    expect(() => checkRelease(dir, "v0.2.0", KEY.pub)).toThrow(
      "TammaFlowEditor-macos-arm64.dmg is not what SHA256SUMS.txt says",
    );
  });

  it("is refused when a signature was swapped, even with the sums made again", () => {
    const dir = release();
    const a = "TammaFlowEditor-macos-arm64.app.tar.gz.sig";
    const b = "TammaFlowEditor-macos-x64.app.tar.gz.sig";
    const [sa, sb] = [readFileSync(join(dir, a)), readFileSync(join(dir, b))];
    writeFileSync(join(dir, a), sb);
    writeFileSync(join(dir, b), sa);
    writeFileSync(join(dir, "SHA256SUMS.txt"), sums(dir));
    expect(() => checkRelease(dir, "v0.2.0", KEY.pub)).toThrow(/does not match/);
  });

  it("is refused when it was signed with another key", () => {
    const other = throwaway();
    expect(() => checkRelease(release(other), "v0.2.0", KEY.pub)).toThrow(/made with key/);
  });

  it("is refused when latest.json is of another tag", () => {
    const dir = release(KEY, "v0.1.0");
    expect(() => checkRelease(dir, "v0.2.0", KEY.pub)).toThrow(
      "latest.json is of version 0.1.0, not 0.2.0",
    );
  });
});

describe("Latest", () => {
  it("compares versions by their numbers", () => {
    expect(newer("0.10.0", "0.9.9")).toBe(true);
    expect(newer("1.0.0", "0.99.99")).toBe(true);
    expect(newer("0.2.1", "0.2.0")).toBe(true);
    expect(newer("0.2.0", "0.2.0")).toBe(false);
    expect(newer("0.1.9", "0.2.0")).toBe(false);
  });

  it("goes to a release only when it is newer than the latest, or there is none", () => {
    expect(marksLatest("v0.2.0", "")).toBe(true);
    expect(marksLatest("v0.2.0", "v0.1.3")).toBe(true);
    expect(marksLatest("v0.1.4", "v0.2.0")).toBe(false);
    expect(marksLatest("v0.2.0", "v0.2.0")).toBe(false);
  });
});
