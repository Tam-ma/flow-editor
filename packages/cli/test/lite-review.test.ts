// Regressions for the review of PR #4: what was published, and when tamma-brain's own checks
// count as having run.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Call,
  checkout,
  cli,
  isTool,
  originOf,
  put,
  read,
  reference,
  sh,
} from "./lite-helpers.ts";

const LITE = ["validate", "--source", "lite"];
interface Pack {
  pack_id: string;
  version: string;
  workflows: [{ title: string }];
}
const edit = (name: string, change: (p: Pack) => void) => {
  const p = JSON.parse(read(name)) as Pack;
  change(p);
  return `${JSON.stringify(p, null, 2)}\n`;
};
const count = (out: string, what: string) => out.split(what).length - 1;

describe("what was published", () => {
  const changed = edit("pack-1.1.1.json", (p) => {
    p.workflows[0].title = "Changed without a new version";
  });

  it("refuses a published version changed in place, against --shipped or --base", () => {
    const { root, packs } = checkout();
    put(root, { [originOf("pack-1.1.1.json")]: changed });
    const file = join(packs, "pack-1.1.1.json");
    for (const against of [
      ["--shipped", join(reference, "pack-1.1.1.json")],
      ["--base", "HEAD"],
    ]) {
      const r = cli([...LITE, ...against, file], root);
      expect(r.out, against[0]).toContain("mutated: ");
      expect(r.code, against[0]).toBe(1);
    }
  });

  it("holds a new pack to the rules for new versions, with no earlier one to compare", () => {
    const { root } = checkout();
    const at = "crates/tamma-brain-core/packs/other/pack-1.0.0.json";
    put(root, {
      [at]: edit("pack.json", (p) => {
        p.pack_id = "other";
      }),
    });
    const r = cli([...LITE, "--base", "HEAD", join(root, at)], root);
    expect(r.code).toBe(1);
    expect(count(r.out, "range-missing: ")).toBe(3);
    expect(count(r.out, "changelog-missing: ")).toBe(5);
  });

  it("refuses a new version below a published one, even when only the new file is given", () => {
    const { root, packs } = checkout();
    put(root, {
      [originOf("pack-1.0.5.json")]: edit("pack.json", (p) => {
        p.version = "1.0.5";
      }),
    });
    for (const given of [join(packs, "pack-1.0.5.json"), packs]) {
      const r = cli([...LITE, "--base", "HEAD", given], root);
      expect(r.out).toContain("older-than-published: 1.0.5 is not newer than the published 1.1.1");
      expect(r.code).toBe(1);
    }
  });

  it("sees a workflow version another published pack has with other content", () => {
    const { root } = checkout();
    const at = "crates/tamma-brain-core/packs/other/pack-1.0.0.json";
    put(root, {
      [at]: edit("pack-1.1.1.json", (p) => {
        p.pack_id = "other";
        p.version = "1.0.0";
        p.workflows[0].title = "Other content";
      }),
    });
    const r = cli([...LITE, "--base", "HEAD", join(root, at)], root);
    expect(r.out).toContain("workflow-version-reused: ");
  });

  it("sees two files with one version, and two contents for one workflow version", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-lite-"));
    put(dir, {
      "a/pack-1.1.1.json": read("pack-1.1.1.json"),
      "b/pack-1.1.1.json": read("pack-1.1.1.json"),
    });
    const twice = cli([...LITE, "."], dir);
    expect(twice.out).toMatch(/b.pack-1\.1\.1\.json:3:\d+: error \[version-bump\] duplicate: /);
    expect(twice.code).toBe(1);
    put(dir, {
      "b/pack-1.1.1.json": edit("pack-1.1.1.json", (p) => {
        p.pack_id = "other";
        p.workflows[0].title = "Other content";
      }),
    });
    const reused = cli([...LITE, "."], dir);
    expect(reused.out).toMatch(/b.pack-1\.1\.1\.json:\d+:\d+: error .*workflow-version-reused/);
    expect(reused.code).toBe(1);
  });

  it("is the same content in a checkout with CRLF line endings", () => {
    const { root, packs } = checkout();
    for (const f of ["pack.json", "pack-1.1.0.json", "pack-1.1.1.json"]) {
      put(root, { [originOf(f)]: read(f).replace(/\n/g, "\r\n") });
    }
    const r = cli([...LITE, "--base", "HEAD", packs], root);
    expect(r.out).toContain("3 definition(s), 0 error(s)");
    expect(r.code).toBe(0);
  });
});

describe("a --base that cannot be read", () => {
  it("is refused when git does not know the revision", () => {
    const { root, packs } = checkout();
    const r = cli([...LITE, "--base", "no-such-branch", packs], root);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--base no-such-branch");
  });

  it("is refused outside a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-lite-"));
    writeFileSync(join(dir, "pack-1.1.1.json"), read("pack-1.1.1.json"));
    const r = cli([...LITE, "--base", "HEAD", "."], dir);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/not a git repository/i);
  });

  it("takes a folder the revision does not have as nothing published there", () => {
    const { root } = checkout();
    put(root, { "drafts/pack-1.1.1.json": read("pack-1.1.1.json") });
    const r = cli([...LITE, "--base", "HEAD", join(root, "drafts")], root);
    expect(r.err).toBe("");
    // New, so held to the rules for new versions: its second workflow has no changelog.
    expect(r.out).toContain("changelog-missing: ");
  });

  it("looks only in the pack's own folder when packs are not kept under packs/", () => {
    const { root } = checkout();
    put(root, {
      "loose/pack-1.1.1.json": read("pack-1.1.1.json"),
      "loose/app/settings.json": "{ // not JSON, and not a pack\n}\n",
    });
    sh("git", ["add", "."], root);
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];
    expect(sh("git", [...who, "commit", "-q", "-m", "loose"], root).status).toBe(0);
    const r = cli([...LITE, "--base", "HEAD", "loose/pack-1.1.1.json"], root);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
  });

  it("says when a checkout has no origin/main to compare with", () => {
    const { root, packs } = checkout();
    const r = cli([...LITE, "--checkout", root, "--base", "origin/gone", packs], root);
    expect(r.code).toBe(2);
    expect(r.err).toContain("origin/gone");
  });
});

describe("options without a value", () => {
  it("are refused, at the end or before another option", () => {
    const file = join(reference, "pack-1.1.1.json");
    for (const flag of [
      "--checkout",
      "--base",
      "--shipped",
      "--flows-bin",
      "--engine",
      "--source",
    ]) {
      for (const argv of [
        [...LITE, file, flag],
        [...LITE, flag, "--json", file],
      ]) {
        const r = cli(argv, reference);
        expect(r.code, argv.join(" ")).toBe(2);
        expect(r.err, argv.join(" ")).toContain(`${flag} needs a value`);
      }
    }
    const r = cli([...LITE, "--flows-bin", "/opt/tbf", file], reference);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--flows-bin goes with --checkout");
  });
});

describe("tamma-brain's own checks", () => {
  const all = ["pack-1.1.0.json", "pack-1.1.1.json", "pack.json"];
  const report = (names: string[], issues: Record<string, unknown[]> = {}) =>
    JSON.stringify(names.map((n) => ({ origin: n, issues: issues[n] ?? [] })));
  const clean = report(all.map(originOf));

  it("run over the whole checkout, so its bundles are checked too", () => {
    const { root, packs } = checkout();
    const bundle = "deploy/lite/r2/packs/reference/1.1.0/bundle.json#pack.json";
    const r = cli(
      [...LITE, "--checkout", root, "--json", join(packs, "pack-1.1.1.json")],
      root,
      (c) =>
        isTool(c, "validate")
          ? {
              status: 1,
              stdout: report([...all.map(originOf), bundle], {
                [bundle]: [{ code: "bundle-source", message: "differs from its source pack" }],
              }),
            }
          : { stdout: "[]" },
    );
    const tools = r.calls.filter((c) => isTool(c, "validate"));
    expect(tools.map((c) => c.args.slice(c.args.indexOf("validate")))).toEqual([
      ["validate", "--json"],
    ]);
    expect(JSON.parse(r.out).tammaBrain).toEqual([
      {
        check: "validate",
        code: "bundle-source",
        message: "differs from its source pack",
        pack: bundle,
      },
    ]);
    expect(r.code).toBe(1);
  });

  it("run again for a file outside the checkout's packs", () => {
    const { root } = checkout();
    const dir = mkdtempSync(join(tmpdir(), "fe-lite-"));
    const file = join(dir, "pack-1.1.1.json");
    writeFileSync(file, read("pack-1.1.1.json"));
    const answer = (c: Call) => {
      if (!isTool(c, "validate")) return { stdout: "[]" };
      return c.args.includes(file)
        ? { status: 1, stdout: report([file], { [file]: [{ code: "schema", message: "bad" }] }) }
        : { stdout: clean };
    };
    const r = cli([...LITE, "--checkout", root, file], dir, answer);
    expect(r.calls.filter((c) => isTool(c, "validate"))).toHaveLength(2);
    expect(r.out).toContain("[tamma-brain-flows validate: schema] bad");
    expect(r.code).toBe(1);
  });

  it("count only when the exit code and the report agree", () => {
    const { root, packs } = checkout();
    const file = join(packs, "pack-1.1.1.json");
    const found = report(all.map(originOf), {
      [originOf("pack-1.1.1.json")]: [{ code: "schema", message: "bad" }],
    });
    const finding = JSON.stringify([{ code: "removed", pack: "a@1.0.0", message: "gone" }]);
    const ok = { validate: { status: 0, stdout: clean }, versions: { status: 0, stdout: "[]" } };
    type Answer = { status: number | null; stdout: string };
    const go = (a: { validate?: Answer; versions?: Answer }) =>
      cli([...LITE, "--checkout", root, file], root, (c) =>
        isTool(c, "validate")
          ? { ...ok.validate, ...a.validate }
          : { ...ok.versions, ...a.versions },
      );
    expect(go({}).code).toBe(0);
    const bad: Record<string, { validate?: Answer; versions?: Answer }> = {
      "a usage error": { validate: { status: 2, stdout: "[]" } },
      "a usage error with a report": { validate: { status: 2, stdout: clean } },
      "killed, with a report": { validate: { status: null, stdout: clean } },
      "an empty validate report": { validate: { status: 0, stdout: "[]" } },
      "failed without a finding": { validate: { status: 1, stdout: clean } },
      "no report": { validate: { status: 0, stdout: "" } },
      "not a list": { validate: { status: 0, stdout: "{}" } },
      "entries of another shape": { validate: { status: 0, stdout: '[{"x":1}]' } },
      "issues of another shape": {
        validate: { status: 1, stdout: `[{"origin":"${originOf(all[0]!)}","issues":[{}]}]` },
      },
      "versions: a usage error": { versions: { status: 2, stdout: "[]" } },
      "versions: failed without a finding": { versions: { status: 1, stdout: "[]" } },
      "versions: entries of another shape": { versions: { status: 1, stdout: "[{}]" } },
      "versions: no report": { versions: { status: 1, stdout: "" } },
    };
    for (const [name, a] of Object.entries(bad)) {
      const r = go(a);
      expect(r.code, name).toBe(1);
      expect(r.out, name).toContain(
        `tamma-brain-flows ${name.startsWith("versions") ? "versions" : "validate"} did not run`,
      );
    }
    for (const a of [
      { validate: { status: 1, stdout: found } },
      { versions: { status: 1, stdout: finding } },
    ]) {
      const r = go(a);
      expect(r.code).toBe(1);
      expect(r.out).not.toContain("did not run");
    }
  });
});
