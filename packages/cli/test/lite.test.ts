import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type CliIO, type ExecResult, run } from "../src/run.ts";

const lite = fileURLToPath(new URL("../../source-lite/", import.meta.url));
const reference = join(lite, "fixtures", "packs", "reference");
const read = (name: string) => readFileSync(join(reference, name), "utf8");

interface Call {
  cmd: string;
  args: string[];
  cwd: string;
}

/** Runs the CLI with a fake command runner that answers like tamma-brain-flows and git. */
function cli(argv: string[], cwd: string, answer: (c: Call) => Partial<ExecResult> = () => ({})) {
  const out: string[] = [];
  const err: string[] = [];
  const calls: Call[] = [];
  const io: CliIO = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    cwd,
    exec: (cmd, args, opts) => {
      const c = { cmd, args, cwd: opts.cwd };
      calls.push(c);
      return { status: 0, stdout: "", stderr: "", ...answer(c) };
    },
  };
  const code = run(argv, io);
  return { code, out: out.join("\n"), err: err.join("\n"), calls };
}

/** A tamma-brain checkout: the exported contract and the reference packs. */
function checkout(): { root: string; packs: string } {
  const root = mkdtempSync(join(tmpdir(), "fe-tb-"));
  const schemas = join(root, "schemas", "flows", "v1");
  mkdirSync(schemas, { recursive: true });
  for (const f of ["lite-pack.schema.json", "lite-catalog.json"]) {
    writeFileSync(join(schemas, f), readFileSync(join(lite, "contract", f), "utf8"));
  }
  const packs = join(root, "crates", "tamma-brain-core", "packs", "reference");
  mkdirSync(packs, { recursive: true });
  for (const f of ["pack.json", "pack-1.1.0.json", "pack-1.1.1.json"]) {
    writeFileSync(join(packs, f), read(f));
  }
  return { root, packs };
}

const isTool = (c: Call, sub: string) => c.args.includes(sub) && !c.args.includes("show");

describe("flow-editor validate --source lite", () => {
  it("passes a reference pack checked against the version before it", () => {
    const r = cli(
      ["validate", "--source", "lite", "--shipped", "pack-1.1.0.json", "pack-1.1.1.json"],
      reference,
    );
    expect(r.err).toBe("");
    expect(r.out).toContain("ok  pack-1.1.1.json");
    expect(r.code).toBe(0);
    expect(r.calls).toEqual([]);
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
    expect(report.files[0].flow).toBe("reference");
    expect(report.files[0].issues[0]).toMatchObject({ code: "loosened-floor", line: 113 });
  });

  it("checks every version in a folder against the one before it", () => {
    // reference@1.1.0 raised min_protocol over 1.0.0 with a minor bump, before versions were
    // checked; tamma-brain lets it stand because it was published (see --base).
    const r = cli(["validate", "--source", "lite", "."], reference);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/pack-1\.1\.0\.json:\d+:\d+: error \[version-bump\] bump-too-small/);
    expect(r.out).not.toMatch(/pack-1\.1\.1\.json:\d+/);
  });

  it("leaves the version rules of a version already on --base alone", () => {
    const { packs } = checkout();
    const r = cli(["validate", "--source", "lite", "--base", "origin/main", packs], packs, (c) =>
      c.cmd === "git" && c.args.join(" ").includes("pack-1.1.1.json")
        ? { status: 128, stderr: "fatal: path does not exist" }
        : c.cmd === "git"
          ? { stdout: read(c.args.at(-1)?.split("/").at(-1) as string) }
          : {},
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    const gits = r.calls.filter((c) => c.cmd === "git");
    expect(gits.map((c) => c.args.slice(0, 1))).toEqual([["show"], ["show"], ["show"]]);
    expect(gits[0]?.args[1]).toMatch(/^origin\/main:\.\/pack/);
  });
});

describe("flow-editor validate --source lite --checkout", () => {
  const validateJson = (files: string[], issues: Record<string, unknown[]>) =>
    JSON.stringify(files.map((f) => ({ origin: f, issues: issues[f] ?? [] })));

  it("reads the contract from the checkout and runs tamma-brain's own checks", () => {
    const { root, packs } = checkout();
    const file = join(packs, "pack-1.1.1.json");
    const r = cli(
      ["validate", "--source", "lite", "--checkout", root, "--json", file],
      root,
      (c) => {
        if (c.cmd === "git") return { stdout: read("pack-1.1.1.json") };
        if (isTool(c, "validate")) {
          return {
            status: 1,
            stdout: validateJson([file], {
              [file]: [{ code: "compile", message: "pack error: something only Rust sees" }],
            }),
          };
        }
        if (isTool(c, "versions")) {
          return {
            status: 1,
            stdout: JSON.stringify([
              {
                code: "needless-bump",
                pack: "reference@1.1.1",
                workflow: "bugfix-fast",
                message: "unchanged since reference@1.1.0; keep version 1.1.0",
              },
              { code: "removed", pack: "reference@0.9.0", message: "published version removed" },
            ]),
          };
        }
        return {};
      },
    );
    expect(r.code).toBe(1);
    const tools = r.calls.filter((c) => c.cmd !== "git");
    expect(tools.map((c) => [c.cmd, c.cwd])).toEqual([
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
      file,
    ]);
    expect(tools[1]?.args.slice(5)).toEqual(["versions", "--base", "origin/main", "--json"]);
    const report = JSON.parse(r.out);
    expect(report.errors).toBe(3);
    expect(report.files[0].issues).toEqual([]);
    expect(report.files[0].tammaBrain).toEqual([
      { check: "validate", code: "compile", message: "pack error: something only Rust sees" },
      {
        check: "versions",
        code: "needless-bump",
        workflow: "bugfix-fast",
        message: "unchanged since reference@1.1.0; keep version 1.1.0",
      },
    ]);
    expect(report.tammaBrain).toEqual([
      {
        check: "versions",
        code: "removed",
        pack: "reference@0.9.0",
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
        if (c.cmd === "git") return { stdout: read("pack-1.1.1.json") };
        if (isTool(c, "validate")) {
          return {
            status: 1,
            stdout: validateJson([file], { [file]: [{ code: "schema", message: "bad" }] }),
          };
        }
        return { stdout: "[]" };
      },
    );
    expect(r.calls.filter((c) => c.cmd !== "git").map((c) => [c.cmd, c.args[0]])).toEqual([
      ["/opt/tbf", "validate"],
      ["/opt/tbf", "versions"],
    ]);
    expect(r.out).toMatch(/pack-1\.1\.1\.json: error \[tamma-brain-flows validate: schema\] bad/);
    expect(r.code).toBe(1);
  });

  it("says when tamma-brain-flows cannot run, and fails", () => {
    const { root, packs } = checkout();
    const r = cli(
      ["validate", "--source", "lite", "--checkout", root, join(packs, "pack-1.1.1.json")],
      root,
      (c) =>
        c.cmd === "git"
          ? { stdout: read("pack-1.1.1.json") }
          : { status: 101, stdout: "", stderr: "error: could not compile `tamma-brain-core`" },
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

  it("keeps --checkout and --base to the Lite source", () => {
    const r = cli(["validate", "--checkout", "/x", "y.json"], tmpdir());
    expect(r.code).toBe(2);
    expect(r.err).toContain("--source lite");
  });
});
