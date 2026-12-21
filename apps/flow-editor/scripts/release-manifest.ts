/**
 * The update feed of a release, `latest.json`, as the Tauri updater reads it (after Tamma
 * Desktop's scripts/desktop-update-manifest.py), the check that a tag is every version, and the
 * checks of a release before it is published: every file and only those, each as summed, and
 * each update signed by the key the editor's updater trusts, checked as the updater checks it.
 *
 *   node scripts/release-manifest.ts check <tag>
 *   node scripts/release-manifest.ts feed <assets-folder> <tag> <notes-file> [<public-key-file>]
 *   node scripts/release-manifest.ts verify <release-folder> <tag> [<public-key-file>]
 *   node scripts/release-manifest.ts latest <tag> [<the latest release's tag>]
 *
 * The public key is the editor's (plugins.updater.pubkey in tauri.conf.json) unless a file of
 * one is given: a pull request's dry run signs with a throwaway key of its own.
 *
 * Run from the repository's root.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO = "Tam-ma/flow-editor";

/** The assets the release workflow names, and the updater's platforms each serves. */
export const ASSETS: Record<string, string> = {
  // Each kind of Mac its own app, as each brings its own processor's Node.
  "darwin-aarch64": "TammaFlowEditor-macos-arm64.app.tar.gz",
  "darwin-x86_64": "TammaFlowEditor-macos-x64.app.tar.gz",
  "windows-x86_64": "TammaFlowEditor-windows-x64-setup.exe",
};

/** What a release is made of, besides the feed and the sums. */
export const INSTALLERS = [
  "TammaFlowEditor-macos-arm64.dmg",
  "TammaFlowEditor-macos-x64.dmg",
  "TammaFlowEditor-windows-x64-setup.exe",
];

/** Every file of a release, and no other. */
export const RELEASE_FILES = [
  ...new Set([
    ...INSTALLERS,
    ...Object.values(ASSETS),
    ...Object.values(ASSETS).map((a) => `${a}.sig`),
    "latest.json",
    "SHA256SUMS.txt",
  ]),
];

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The version a tag names; an error when it is no `v<major>.<minor>.<patch>`. */
export function versionOf(tag: string): string {
  const version = tag.startsWith("v") ? tag.slice(1) : "";
  if (!SEMVER.test(version))
    throw new Error(`A release tag is v<major>.<minor>.<patch>, not ${tag}`);
  return version;
}

/** Whether version `a` comes after `b`, by their numbers. */
export function newer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < 3; i++) if (x![i] !== y![i]) return x![i]! > y![i]!;
  return false;
}

/** Whether the release of `tag` becomes Latest: never over a newer one. */
export function marksLatest(tag: string, latest: string): boolean {
  return !latest || newer(versionOf(tag), versionOf(latest));
}

/** The versions written in the app's files, by file. */
export function versions(root: string): Record<string, string> {
  const json = (p: string) => JSON.parse(readFileSync(join(root, p), "utf8")).version as string;
  const cargo = readFileSync(join(root, "apps/flow-editor/src-tauri/Cargo.toml"), "utf8");
  const pkg = /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m.exec(cargo)?.[1] ?? "";
  return {
    "apps/flow-editor/src-tauri/tauri.conf.json": json(
      "apps/flow-editor/src-tauri/tauri.conf.json",
    ),
    "apps/flow-editor/src-tauri/Cargo.toml": pkg,
    "apps/flow-editor/package.json": json("apps/flow-editor/package.json"),
  };
}

/** Each file whose version is not the tag's, in a line. */
export function mismatches(tag: string, found: Record<string, string>): string[] {
  const want = versionOf(tag);
  return Object.entries(found)
    .filter(([, v]) => v !== want)
    .map(([file, v]) => `${file} has version ${v || "(none)"}, the tag ${tag} says ${want}`);
}

/** A minisign public key, in the form the updater's config holds it (base64 of the key file). */
export function publicKey(config: string): { id: string; key: Buffer } {
  const lines = Buffer.from(config.trim(), "base64").toString().split("\n");
  const raw = Buffer.from(lines[1] ?? "", "base64");
  if (
    !lines[0]?.startsWith("untrusted comment:") ||
    raw.length !== 42 ||
    raw.toString("latin1", 0, 2) !== "Ed"
  )
    throw new Error("the updater's public key is no minisign public key");
  return { id: keyId(raw.subarray(2, 10)), key: raw.subarray(10) };
}

/** A key's number as minisign shows it. */
const keyId = (n: Buffer) => Buffer.from(n).reverse().toString("hex").toUpperCase();

const ed25519 = (key: Buffer) =>
  createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: key.toString("base64url") },
    format: "jwk",
  });

/**
 * Checks a `.sig` of the Tauri signer (base64 of a minisign signature) against `bytes`, as the
 * updater does: made with the key it trusts, of these very bytes, and its trusted comment as
 * signed. Throws with the reason when not.
 */
export function verifySignature(bytes: Buffer | string, sig: string, config: string): void {
  const trusted = publicKey(config);
  const lines = Buffer.from(sig.trim(), "base64").toString().split("\n");
  const signature = Buffer.from(lines[1] ?? "", "base64");
  const global = Buffer.from(lines[3] ?? "", "base64");
  const comment = lines[2]?.startsWith("trusted comment: ") ? lines[2].slice(17) : null;
  const alg = signature.toString("latin1", 0, 2);
  if (
    !lines[0]?.startsWith("untrusted comment:") ||
    signature.length !== 74 ||
    (alg !== "ED" && alg !== "Ed") ||
    comment === null ||
    global.length !== 64
  )
    throw new Error("the .sig is no minisign signature");
  const made = keyId(signature.subarray(2, 10));
  if (made !== trusted.id)
    throw new Error(`the signature was made with key ${made}, and the editor trusts ${trusted.id}`);
  const key = ed25519(trusted.key);
  const sigBytes = signature.subarray(10);
  // "ED" signs the file's BLAKE2b-512, as the Tauri signer does; "Ed" the file itself.
  const message =
    alg === "ED" ? createHash("blake2b512").update(bytes).digest() : Buffer.from(bytes);
  if (!verify(null, message, key, sigBytes))
    throw new Error("the signature does not match the file");
  if (!verify(null, Buffer.concat([sigBytes, Buffer.from(comment)]), key, global))
    throw new Error("the signature's trusted comment was changed");
}

export interface Feed {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, { signature: string; url: string }>;
}

/**
 * The feed, from the assets in `dir` and their signatures; an error when one is missing, or not
 * signed by the key `pubkey` (the updater's config form).
 */
export function feed(
  dir: string,
  tag: string,
  notes: string,
  pubkey: string,
  now = new Date(),
): Feed {
  const version = versionOf(tag);
  const platforms: Feed["platforms"] = {};
  for (const [platform, asset] of Object.entries(ASSETS)) {
    const size = statSync(join(dir, asset), { throwIfNoEntry: false })?.size ?? 0;
    if (!size) throw new Error(`${asset} is missing or empty (${platform})`);
    let signature = "";
    try {
      signature = readFileSync(join(dir, `${asset}.sig`), "utf8").trim();
    } catch {}
    if (!signature)
      throw new Error(
        `${asset}.sig is missing or empty: was TAURI_SIGNING_PRIVATE_KEY set for the build?`,
      );
    try {
      verifySignature(readFileSync(join(dir, asset)), signature, pubkey);
    } catch (e) {
      throw new Error(`${asset}: ${(e as Error).message}`);
    }
    platforms[platform] = {
      signature,
      url: `https://github.com/${REPO}/releases/download/${tag}/${asset}`,
    };
  }
  for (const installer of INSTALLERS)
    if (!statSync(join(dir, installer), { throwIfNoEntry: false })?.size)
      throw new Error(`${installer} is missing or empty`);
  return { version, notes: notes.trim(), pub_date: now.toISOString(), platforms };
}

const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

/** SHA256SUMS.txt of every file in `dir` but itself, as `sha256sum` writes it. */
export function sums(dir: string): string {
  return readdirSync(dir)
    .filter((n) => n !== "SHA256SUMS.txt" && statSync(join(dir, n)).isFile())
    .sort()
    .map((n) => `${sha256(join(dir, n))}  ${n}\n`)
    .join("");
}

/**
 * Checks a release's files as they will be published: every one of RELEASE_FILES and no other,
 * each as SHA256SUMS.txt says, latest.json of `tag` and of these very signatures, and each update
 * signed by the key `pubkey`. Returns the files' names; throws with the first thing wrong.
 */
export function checkRelease(dir: string, tag: string, pubkey: string): string[] {
  const names = readdirSync(dir).sort();
  const missing = RELEASE_FILES.filter((n) => !names.includes(n));
  if (missing.length) throw new Error(`missing from the release: ${missing.join(", ")}`);
  const extra = names.filter((n) => !RELEASE_FILES.includes(n));
  if (extra.length) throw new Error(`not part of a release: ${extra.join(", ")}`);

  const listed = new Map(
    readFileSync(join(dir, "SHA256SUMS.txt"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const m = /^([0-9a-f]{64}) {2}(\S.*)$/.exec(line);
        if (!m) throw new Error(`SHA256SUMS.txt has a line that is no sum: ${line}`);
        return [m[2]!, m[1]!] as const;
      }),
  );
  for (const n of names.filter((n) => n !== "SHA256SUMS.txt")) {
    if (!listed.has(n)) throw new Error(`SHA256SUMS.txt does not list ${n}`);
    if (listed.get(n) !== sha256(join(dir, n)))
      throw new Error(`${n} is not what SHA256SUMS.txt says`);
  }
  if (listed.size !== names.length - 1)
    throw new Error("SHA256SUMS.txt lists a file that is not in the release");

  const version = versionOf(tag);
  const latest = JSON.parse(readFileSync(join(dir, "latest.json"), "utf8")) as Feed;
  if (latest.version !== version)
    throw new Error(`latest.json is of version ${latest.version}, not ${version}`);
  if (
    Object.keys(latest.platforms ?? {})
      .sort()
      .join() !== Object.keys(ASSETS).sort().join()
  )
    throw new Error(`latest.json's platforms are not ${Object.keys(ASSETS).join(", ")}`);
  for (const [platform, asset] of Object.entries(ASSETS)) {
    const entry = latest.platforms[platform]!;
    if (entry.url !== `https://github.com/${REPO}/releases/download/${tag}/${asset}`)
      throw new Error(`latest.json's ${platform} is at ${entry.url}`);
    const sig = readFileSync(join(dir, `${asset}.sig`), "utf8").trim();
    if (entry.signature !== sig)
      throw new Error(`latest.json's signature of ${asset} does not match ${asset}.sig`);
    try {
      verifySignature(readFileSync(join(dir, asset)), sig, pubkey);
    } catch (e) {
      throw new Error(`${asset}: ${(e as Error).message}`);
    }
  }
  return names;
}

/** The public key in `file`, or the one the editor's updater trusts. */
function pubkeyOf(file: string | undefined): string {
  if (file) return readFileSync(file, "utf8").trim();
  const conf = JSON.parse(readFileSync("apps/flow-editor/src-tauri/tauri.conf.json", "utf8"));
  return conf.plugins.updater.pubkey as string;
}

function main(args: string[]) {
  const [what, ...rest] = args;
  if (what === "check" && rest.length === 1) {
    const wrong = mismatches(rest[0]!, versions(process.cwd()));
    for (const line of wrong) console.error(`::error::${line}`);
    if (wrong.length) process.exit(1);
    console.log(`every version is ${versionOf(rest[0]!)}`);
  } else if (what === "feed" && (rest.length === 3 || rest.length === 4)) {
    const [dir, tag, notesFile, keyFile] = rest as [string, string, string, string?];
    const pubkey = pubkeyOf(keyFile);
    const out = feed(dir, tag, readFileSync(notesFile, "utf8"), pubkey);
    writeFileSync(join(dir, "latest.json"), `${JSON.stringify(out, null, 2)}\n`);
    writeFileSync(join(dir, "SHA256SUMS.txt"), sums(dir));
    console.log(
      `latest.json: ${out.version}, ${Object.keys(out.platforms).join(", ")}, signed by ${publicKey(pubkey).id}`,
    );
  } else if (what === "verify" && (rest.length === 2 || rest.length === 3)) {
    const [dir, tag, keyFile] = rest as [string, string, string?];
    const pubkey = pubkeyOf(keyFile);
    const names = checkRelease(dir, tag, pubkey);
    console.log(
      `the release of ${tag} is whole: ${names.length} files, as summed, signed by ${publicKey(pubkey).id}`,
    );
  } else if (what === "latest" && (rest.length === 1 || rest.length === 2)) {
    console.log(marksLatest(rest[0]!, rest[1] ?? "") ? "true" : "false");
  } else {
    console.error(
      "usage: release-manifest.ts check <tag> | feed <dir> <tag> <notes-file> [<key-file>] | verify <dir> <tag> [<key-file>] | latest <tag> [<latest-tag>]",
    );
    process.exit(2);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
