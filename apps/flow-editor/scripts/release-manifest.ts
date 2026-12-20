/**
 * The update feed of a release, `latest.json`, as the Tauri updater reads it (after Tamma
 * Desktop's scripts/desktop-update-manifest.py), and the check that a tag is every version.
 *
 *   node scripts/release-manifest.ts check <tag>
 *   node scripts/release-manifest.ts feed <assets-folder> <tag> <notes-file>
 *
 * Run from the repository's root.
 */
import { readFileSync, statSync, writeFileSync } from "node:fs";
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

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** The version a tag names; an error when it is no `v<major>.<minor>.<patch>`. */
export function versionOf(tag: string): string {
  const version = tag.startsWith("v") ? tag.slice(1) : "";
  if (!SEMVER.test(version))
    throw new Error(`A release tag is v<major>.<minor>.<patch>, not ${tag}`);
  return version;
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

export interface Feed {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, { signature: string; url: string }>;
}

/** The feed, from the assets in `dir` and their signatures; an error when one is missing. */
export function feed(dir: string, tag: string, notes: string, now = new Date()): Feed {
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

function main(args: string[]) {
  const [what, ...rest] = args;
  if (what === "check" && rest.length === 1) {
    const wrong = mismatches(rest[0]!, versions(process.cwd()));
    for (const line of wrong) console.error(`::error::${line}`);
    if (wrong.length) process.exit(1);
    console.log(`every version is ${versionOf(rest[0]!)}`);
  } else if (what === "feed" && rest.length === 3) {
    const [dir, tag, notesFile] = rest as [string, string, string];
    const out = feed(dir, tag, readFileSync(notesFile, "utf8"));
    writeFileSync(join(dir, "latest.json"), `${JSON.stringify(out, null, 2)}\n`);
    console.log(`latest.json: ${out.version}, ${Object.keys(out.platforms).join(", ")}`);
  } else {
    console.error("usage: release-manifest.ts check <tag> | feed <dir> <tag> <notes-file>");
    process.exit(2);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
