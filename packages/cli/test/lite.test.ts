import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Call, checkout, cli, isTool, originOf, read, samples } from "./lite-helpers.ts";

describe("flow-editor validate --source lite", () => {
  it("checks a pack against the version before it", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-lite-"));
    const shipped = ["--shipped", join(samples, "pack-1.1.0.json"), "pack.json"];
    const go = (body: string) => {
      writeFileSync(join(dir, "pack.json"), body);
      return cli(["validate", "--source", "lite", ...shipped], dir);
    };
    const r = go(read("pack-1.1.1.json"));
    expect(r.out).toContain(
      'must say which engine and gateway it needs: {"engine": ">=3", "gateway": ">=0.2.0"} or higher (requires-missing)',
    );
    expect(r.code).toBe(1);
    const declared = go(
      read("pack-1.1.1.json").replace(
        '"workflow_id": "paper-plane",',
        '"workflow_id": "paper-plane", "requires": {"engine": ">=3", "gateway": ">=0.2.0"},',
      ),
    );
    expect(declared.err).toBe("");
    expect(declared.out).toContain("ok  pack.json");
    expect(declared.code).toBe(0);
    expect(declared.calls).toEqual([]);
  });

  it("reports an error with file:line:column and the flow it is in", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-lite-"));
    writeFileSync(
      join(dir, "pack-1.1.1.json"),
      read("pack-1.1.1.json").replace('"max_retries": 2', '"max_retries": 12'),
    );
    const r = cli(["validate", "--source", "lite", "--json", "."], dir);
    expect(r.code).toBe(1);
    const report = JSON.parse(r.out);
    expect(report.files[0].flow).toBe("sample-pack");
    expect(report.files[0].issues[0]).toMatchObject({ code: "loosened-floor", line: 81 });
  });

  it("checks every version in a folder against the one before it", () => {
    // sample-pack@1.1.0 raised min_protocol over 1.0.0 with a minor bump, before versions were
    // checked; tamma-brain lets it stand because it was published (see --base).
    const r = cli(["validate", "--source", "lite", "."], samples);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /pack-1\.1\.0\.json:\d+:\d+: error \[version-bump\] .*\(bump-too-small\)/,
    );
    expect(r.out).not.toMatch(/pack-1\.1\.1\.json:\d+/);
  });

  it("leaves the version rules of a version already on --base alone", () => {
    const { packs } = checkout();
    const r = cli(["validate", "--source", "lite", "--base", "origin/main", packs], packs);
    expect(r.err).toBe("");
    expect(r.out).toContain("3 definition(s), 0 error(s)");
    expect(r.code).toBe(0);
  });
});

describe("flow-editor validate --source lite --checkout", () => {
  const packs3 = ["pack-1.1.0.json", "pack-1.1.1.json", "pack.json"];
  /** What `validate --json` prints for the whole checkout, with issues for some files. */
  const wide = (issues: Record<string, unknown[]>) =>
    JSON.stringify(packs3.map((f) => ({ origin: originOf(f), issues: issues[f] ?? [] })));

  it("reads the contract from the checkout and runs tamma-brain's own checks", () => {
    const { root, packs } = checkout();
    const file = join(packs, "pack-1.1.1.json");
    const r = cli(
      ["validate", "--source", "lite", "--checkout", root, "--json", file],
      root,
      (c) => {
        if (isTool(c, "validate")) {
          return {
            status: 1,
            stdout: wide({
              "pack-1.1.1.json": [
                { code: "compile", message: "pack error: something only Rust sees" },
              ],
            }),
          };
        }
        if (isTool(c, "versions")) {
          return {
            status: 1,
            stdout: JSON.stringify([
              {
                code: "needless-bump",
                pack: "sample-pack@1.1.1",
                workflow: "quick-card",
                message: "unchanged since sample-pack@1.1.0; keep version 1.1.0",
              },
              { code: "removed", pack: "sample-pack@0.9.0", message: "published version removed" },
            ]),
          };
        }
        return {};
      },
    );
    expect(r.code).toBe(1);
    const tools = r.calls.filter((c: Call) => c.cmd !== "git");
    expect(tools.map((c) => [c.cmd, c.cwd])).toEqual([
      ["cargo", root],
      ["cargo", root],
      ["cargo", root],
    ]);
    expect(tools[0]?.args).toEqual([
      "run",
      "-q",
      "-p",
      "tamma-brain-flows",
      "--",
      "validate",
      "--json",
    ]);
    expect(tools[1]?.args.slice(5)).toEqual(["versions", "--base", "origin/main", "--json"]);
    expect(tools[2]?.args.slice(5)).toEqual(["release", "--check"]);
    const report = JSON.parse(r.out);
    expect(report.errors).toBe(3);
    expect(report.files[0].issues).toEqual([]);
    expect(report.files[0].tammaBrain).toEqual([
      { check: "validate", code: "compile", message: "pack error: something only Rust sees" },
      {
        check: "versions",
        code: "needless-bump",
        workflow: "quick-card",
        message: "unchanged since sample-pack@1.1.0; keep version 1.1.0",
      },
    ]);
    expect(report.tammaBrain).toEqual([
      {
        check: "versions",
        code: "removed",
        pack: "sample-pack@0.9.0",
        message: "published version removed",
      },
    ]);
  });

  it("prints tamma-brain's findings next to the editor's own", () => {
    const { root, packs } = checkout();
    const file = join(packs, "pack-1.1.1.json");
    const r = cli(
      ["validate", "--source", "lite", "--checkout", root, "--flows-bin", "/opt/tbf", file],
      root,
      (c) => {
        if (isTool(c, "validate")) {
          return {
            status: 1,
            stdout: wide({ "pack-1.1.1.json": [{ code: "schema", message: "bad" }] }),
          };
        }
        return { stdout: "[]" };
      },
    );
    expect(r.calls.filter((c: Call) => c.cmd !== "git").map((c) => [c.cmd, c.args[0]])).toEqual([
      ["/opt/tbf", "validate"],
      ["/opt/tbf", "versions"],
      ["/opt/tbf", "release"],
    ]);
    expect(r.out).toMatch(/pack-1\.1\.1\.json: error \[tamma-brain-flows validate: schema\] bad/);
    expect(r.code).toBe(1);
  });

  it("says when tamma-brain-flows cannot run, and fails", () => {
    const { root, packs } = checkout();
    const r = cli(
      ["validate", "--source", "lite", "--checkout", root, join(packs, "pack-1.1.1.json")],
      root,
      () => ({ status: 101, stdout: "", stderr: "error: could not compile `tamma-brain-core`" }),
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("tamma-brain-flows validate did not run");
    expect(r.out).toContain("could not compile");
  });

  it("refuses a checkout without the Lite contract", () => {
    const empty = mkdtempSync(join(tmpdir(), "fe-tb-"));
    const r = cli(["validate", "--source", "lite", "--checkout", empty, "x.json"], empty);
    expect(r.code).toBe(2);
    expect(r.err).toContain("lite-pack.schema.json");
  });

  it("keeps --base to the Lite source, and --checkout to the checkout of the source", () => {
    const r = cli(["validate", "--base", "HEAD", "y.json"], tmpdir());
    expect(r.code).toBe(2);
    expect(r.err).toContain("--source lite");
    const d = cli(["validate", "--checkout", "/x", "y.json"], tmpdir());
    expect(d.code).toBe(2);
    expect(d.err).toContain("not a tamma-desktop checkout");
  });
});
