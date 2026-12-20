// Lite packs in a flows checkout: tamma-brain's own checks run on that folder, and its checkout
// gives only the tool and the contract.
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecResult } from "../src/run.ts";
import { type Call, checkout, cli, isTool, put, read, repo, sh } from "./lite-helpers.ts";

const LITE = ["validate", "--source", "lite"];
const LAYOUT = JSON.stringify({
  layout_version: 1,
  sources: { local: { path: "local" }, lite: { path: "tiers/lite" } },
});
const PLACES = ["1.0.0", "1.1.0", "1.1.1"].map((v) => `sample-pack/${v}.json`);
const TEXTS = [read("pack.json"), read("pack-1.1.0.json"), read("pack-1.1.1.json")];

/** A flows checkout, all published, with what `more` adds; its folder of Lite packs. */
function flows(more: Record<string, string> = {}, packs = true) {
  const root = repo({
    "flows.json": LAYOUT,
    "local/sample.one/1.0.0.json": "{}",
    ...(packs ? Object.fromEntries(PLACES.map((p, i) => [`tiers/lite/${p}`, TEXTS[i]!])) : {}),
    ...more,
  });
  return { root, lite: join(root, "tiers", "lite") };
}

const clean = (places = PLACES) => JSON.stringify(places.map((origin) => ({ origin, issues: [] })));
/** tamma-brain-flows with nothing to say, or `over` for a command. */
const tool =
  (over: { validate?: Partial<ExecResult>; versions?: Partial<ExecResult> } = {}) =>
  (c: Call): Partial<ExecResult> =>
    isTool(c, "validate")
      ? { stdout: clean(), ...over.validate }
      : { stdout: "[]", ...over.versions };
const toolCalls = (calls: Call[]) =>
  calls
    .filter((c) => c.cmd !== "git")
    .map((c) => c.args.slice(Math.max(0, c.args.indexOf("--") + 1)));

describe("packs in a flows checkout", () => {
  it("are checked by tamma-brain where they are, and its checkout only runs the tool", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows();
    const r = cli([...LITE, "--checkout", brain, "--flows", lite], root, tool());
    expect(r.out).toContain("3 definition(s), 0 error(s)");
    expect(r.code).toBe(0);
    const tools = r.calls.filter((c) => c.cmd !== "git");
    expect(tools.map((c) => [c.cmd, c.cwd])).toEqual([
      ["cargo", brain],
      ["cargo", brain],
    ]);
    // Not `release --check`: that is about tamma-brain's own build.
    expect(toolCalls(r.calls)).toEqual([
      ["validate", "--packs", lite, "--json"],
      ["versions", "--packs", lite, "--base", "origin/main", "--json"],
    ]);
  });

  it("are known by their flows.json, without --flows", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows();
    for (const path of [lite, join(lite, "sample-pack"), join(lite, ...PLACES[2]!.split("/"))]) {
      const r = cli([...LITE, "--checkout", brain, path], root, tool());
      expect(r.code, path).toBe(0);
      expect(toolCalls(r.calls)[0], path).toEqual(["validate", "--packs", lite, "--json"]);
    }
  });

  it("keep --root for tamma-brain's own folder", () => {
    const { root: brain, packs } = checkout();
    const r = cli([...LITE, "--checkout", brain, packs], brain, () => ({ stdout: "[]" }));
    for (const args of toolCalls(r.calls)) expect(args).not.toContain("--packs");
    expect(toolCalls(r.calls).map((a) => a[0])).toContain("release");
  });

  it("have tamma-brain's findings on their files, and the others' named", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows();
    const bad = JSON.parse(clean());
    bad[0].issues = [{ code: "compile", message: "of another file" }];
    bad[2].issues = [{ code: "path", message: "this pack belongs in a/b.json" }];
    const r = cli(
      [...LITE, "--checkout", brain, "--json", join(lite, ...PLACES[2]!.split("/"))],
      root,
      tool({
        validate: { status: 1, stdout: JSON.stringify(bad) },
        versions: {
          status: 1,
          stdout: JSON.stringify([
            { code: "needless-bump", pack: "sample-pack@1.1.1", message: "unchanged" },
          ]),
        },
      }),
    );
    const report = JSON.parse(r.out);
    expect(report.files).toHaveLength(1);
    expect(report.files[0].tammaBrain.map((f: { code: string }) => f.code)).toEqual([
      "path",
      "needless-bump",
    ]);
    expect(report.tammaBrain).toEqual([
      { check: "validate", code: "compile", message: "of another file", pack: PLACES[0] },
    ]);
    expect(r.code).toBe(1);
  });

  it("take the published packs from their own repository, all of them", () => {
    const { root, lite } = flows();
    const file = join(lite, ...PLACES[2]!.split("/"));
    put(lite, { [PLACES[2]!]: TEXTS[2]!.replace('"Fold slowly"', '"Fold fast"') });
    const r = cli([...LITE, "--base", "HEAD", file], root);
    expect(r.out).toContain("mutated");
    // A new version with the same playbook version as a published one of another pack.
    put(lite, { [PLACES[2]!]: TEXTS[2]! });
    const other = TEXTS[2]!
      .replaceAll('"sample-pack"', '"other-pack"')
      .replace('"Sample: fold a paper plane"', '"Other content"');
    put(lite, { "other-pack/1.1.1.json": other });
    const again = cli([...LITE, "--base", "HEAD", join(lite, "other-pack")], root);
    expect(again.out).toContain("workflow-version-reused");
  });

  it("are refused in the wrong place, and with anything else beside them", () => {
    const { root, lite } = flows();
    put(lite, {
      "sample-pack/1.2.0.json": TEXTS[1]!,
      "sample-pack/.hidden": "x",
      "sample-pack/.DS_Store": "x",
      "stray.json": "{}",
    });
    const r = cli([...LITE, "--flows", lite], root);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /1\.2\.0\.json:\d+:\d+: error \[path-mismatch\] path: .*sample-pack\/1\.1\.0/,
    );
    expect(r.out).toContain("sample-pack/.hidden: error [path-mismatch] not a <version>.json file");
    expect(r.out).toContain("stray.json: error [path-mismatch] a pack belongs in");
    const report = JSON.parse(cli([...LITE, "--flows", lite, "--json"], root).out);
    expect(report.folder.map((p: { file: string }) => p.file)).toEqual([
      "sample-pack/.hidden",
      "stray.json",
    ]);
    expect(report.errors).toBeGreaterThanOrEqual(3);
  });

  it.skipIf(process.platform === "win32")("are refused through a link", () => {
    const { root, lite } = flows();
    const link = join(root, "linked");
    symlinkSync(lite, link);
    const r = cli([...LITE, "--flows", link], root);
    expect([r.code, r.err]).toEqual([2, expect.stringContaining("is a link")]);
  });

  it("are all in tamma-brain's report, also those not asked about", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows();
    const one = join(lite, ...PLACES[2]!.split("/"));
    const r = cli(
      [...LITE, "--checkout", brain, one],
      root,
      tool({ validate: { stdout: clean([PLACES[2]!]) } }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/validate did not run: its report leaves out .*1\.0\.0\.json, .*1\.1\.0/);
  });

  it("must each be there when they are named", () => {
    const { root, lite } = flows();
    const there = join(lite, ...PLACES[2]!.split("/"));
    mkdirSync(join(lite, "empty-pack"));
    put(lite, { "sample-pack/notes.txt": "x" });
    for (const named of ["sample-pack/2.0.0.json", "empty-pack", "sample-pack/notes.txt"]) {
      const r = cli([...LITE, there, join(lite, ...named.split("/"))], root);
      expect([r.code, r.err], named).toEqual([2, expect.stringMatching(/no Lite packs? (in|at) /)]);
      expect(r.err).toContain(named.split("/").at(-1));
      expect(r.err).not.toContain("1.1.1.json");
    }
  });

  it("say what did not run, and why", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows();
    const why = "sample-pack/a.txt: not a <version>.json file";
    const r = cli(
      [...LITE, "--checkout", brain, "--flows", lite],
      root,
      tool({ validate: { status: 1, stdout: "", stderr: `${why}\n` } }),
    );
    expect(r.out).toContain(`tamma-brain-flows validate did not run: ${why}`);
    expect(r.code).toBe(1);
  });
});

describe("the first packs of a flows checkout", () => {
  it("are said to be the first only when the base has none", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows({}, false);
    put(lite, { [PLACES[0]!]: TEXTS[0]! });
    const answer = tool({ validate: { stdout: clean([PLACES[0]!]) } });
    const run = () => cli([...LITE, "--checkout", brain, "--flows", lite], root, answer);
    expect(toolCalls(run().calls)[1]).toEqual([
      "versions",
      "--packs",
      lite,
      "--base",
      "origin/main",
      "--first",
      "--json",
    ]);
    // Once they are published, no more.
    const git = (...args: string[]) => expect(sh("git", args, root).status).toBe(0);
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "packs");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    expect(toolCalls(run().calls)[1]).not.toContain("--first");
  });

  it("are not the packs of a renamed folder, whose history would be lost", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows();
    const moved = join(root, "tiers", "packs");
    renameSync(lite, moved);
    for (const more of [[], ["--checkout", brain]]) {
      const r = cli([...LITE, ...more, "--base", "origin/main", "--flows", moved], root, tool());
      expect(r.code).toBe(2);
      expect(r.err).toContain("tiers/lite/sample-pack/1.0.0.json");
      expect(r.err).toContain("history");
      expect(toolCalls(r.calls)).toEqual([]);
    }
  });

  it("are not the packs of another folder under new ids either", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows();
    rmSync(lite, { recursive: true });
    const now = join(root, "packs");
    put(root, {
      "flows.json": LAYOUT.replace("tiers/lite", "packs"),
      "packs/new-pack/1.0.0.json": TEXTS[0]!.replaceAll('"sample-pack"', '"new-pack"'),
    });
    const refused = (folder: string, base = "origin/main") => {
      const r = cli([...LITE, "--checkout", brain, "--base", base, folder], root, tool());
      expect([r.code, toolCalls(r.calls)]).toEqual([2, []]);
      expect(r.err).toContain("tiers/lite");
      expect(r.err).toContain("history");
    };
    refused(now);
    // Nor when the new folder has something at the base too.
    const other = flows({
      "packs/new-pack/1.0.0.json": TEXTS[0]!.replaceAll('"sample-pack"', '"new-pack"'),
    });
    put(other.root, { "flows.json": LAYOUT.replace("tiers/lite", "packs") });
    const r = cli([...LITE, "--base", "origin/main", join(other.root, "packs")], other.root);
    expect([r.code, r.err]).toEqual([2, expect.stringContaining("history")]);
  });

  it("are looked for everywhere when the base has no flows.json", () => {
    const { root: brain } = checkout();
    const root = repo({ "old/any-name.json": TEXTS[0]!, "README.md": '"pack_id"' });
    put(root, {
      "flows.json": LAYOUT,
      [`tiers/lite/new-pack/1.0.0.json`]: TEXTS[0]!.replaceAll('"sample-pack"', '"new-pack"'),
    });
    const r = cli([...LITE, "--checkout", brain, join(root, "tiers", "lite")], root, tool());
    expect([r.code, r.err]).toEqual([2, expect.stringContaining("old/any-name.json")]);
  });

  it("are the first when the base's folder for them is empty", () => {
    const { root: brain } = checkout();
    // Made-up examples elsewhere are not what was published.
    const { root } = flows({ "examples/lite/sample-pack/1.0.0.json": TEXTS[0]! }, false);
    rmSync(join(root, "tiers"), { recursive: true, force: true });
    put(root, {
      "flows.json": LAYOUT.replace("tiers/lite", "packs"),
      [`packs/${PLACES[0]}`]: TEXTS[0]!,
    });
    const answer = tool({ validate: { stdout: clean([PLACES[0]!]) } });
    const r = cli([...LITE, "--checkout", brain, join(root, "packs")], root, answer);
    expect(toolCalls(r.calls)[1]).toContain("--first");
  });

  it("are not taken for the first when the base's flows.json cannot be read", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows({ "flows.json": '{"layout_version": 99, "sources": {}}' }, false);
    put(root, { "flows.json": LAYOUT, [`tiers/lite/${PLACES[0]}`]: TEXTS[0]! });
    const r = cli([...LITE, "--checkout", brain, lite], root, tool());
    expect([r.code, toolCalls(r.calls)]).toEqual([2, []]);
    expect(r.err).toContain("layout_version is 99");
  });

  it("are not guessed from a revision that git cannot read", () => {
    const { root: brain } = checkout();
    const { root, lite } = flows();
    const argv = [...LITE, "--checkout", brain, "--base", "nope", "--flows", lite];
    const r = cli(argv, root, tool());
    expect([r.code, toolCalls(r.calls)]).toEqual([2, []]);
  });
});

describe("a tamma-brain that checks packs only with --packs", () => {
  it("is said to be one, and never passes, for packs in its own folder", () => {
    const { root: brain, packs } = checkout();
    const usage = {
      status: 2,
      stdout: "",
      stderr: "usage: … versions --packs <dir> --base <rev>\n",
    };
    const r = cli([...LITE, "--checkout", brain, packs], brain, () => usage);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/validate did not run: .*flows checkout/);
    expect(r.out).toMatch(/versions did not run: .*flows checkout/);
  });
});

describe("--flows for Lite", () => {
  const { root, lite } = flows();

  it("takes only files that are in the folder", () => {
    const loose = mkdtempSync(join(tmpdir(), "fe-loose-"));
    put(loose, { "a/1.0.0.json": TEXTS[0]! });
    const r = cli([...LITE, "--flows", lite, join(loose, "a", "1.0.0.json")], root);
    expect([r.code, r.err]).toEqual([2, expect.stringContaining("is not in")]);
    rmSync(loose, { recursive: true });
    // Nor one of another source, beside packs.
    const other = join(root, "local", "sample.one", "1.0.0.json");
    expect(cli([...LITE, lite, other], root).code).toBe(2);
  });

  it("needs a folder with packs", () => {
    const none = join(root, "local");
    rmSync(join(none, "sample.one"), { recursive: true, force: true });
    put(none, { "README.md": "x" });
    for (const folder of [none, join(root, "nowhere")]) {
      const r = cli([...LITE, "--flows", folder], root);
      expect(r.code, folder).toBe(2);
      expect(r.err).toContain(folder);
    }
  });

  it("takes only a flows.json and a folder that the app takes too", () => {
    for (const given of [[], ["--flows"]]) {
      const newer = flows({ "flows.json": LAYOUT.replace(":1", ":99") });
      const r = cli([...LITE, ...given, newer.lite], newer.root);
      expect([r.code, r.err]).toEqual([2, expect.stringContaining("layout_version is 99")]);
    }
    const broken = flows({ "flows.json": '{"layout_version": PRIVATE' });
    const r = cli([...LITE, broken.lite], broken.root);
    expect([r.code, r.err]).toEqual([2, expect.stringContaining("flows.json")]);
    expect(r.err).not.toContain("PRIV");
  });

  it.skipIf(process.platform === "win32")("takes no folder below a link", () => {
    const { root, lite } = flows();
    const real = join(root, "real");
    renameSync(join(root, "tiers"), real);
    symlinkSync(real, join(root, "tiers"));
    for (const given of [[lite], ["--flows", lite]]) {
      const r = cli([...LITE, ...given], root);
      expect([r.code, r.err], given.join(" ")).toEqual([2, expect.stringContaining("link")]);
    }
  });

  it("puts no text of a pack that is not JSON in the report", () => {
    const { root, lite } = flows({ "tiers/lite/sample-pack/1.2.0.json": '{"pack_id": PRIVATE' });
    for (const base of [[], ["--base", "HEAD"]]) {
      const r = cli([...LITE, ...base, "--flows", lite], root);
      expect(r.code).not.toBe(0);
      expect(r.out + r.err).not.toContain("PRIV");
    }
  });

  it("does not go with the flags of another source", () => {
    for (const argv of [
      ["validate", "--flows", lite],
      [...LITE, "--flows", lite, "--tamma-check"],
    ])
      expect(cli(argv, root).code).toBe(2);
  });
});
