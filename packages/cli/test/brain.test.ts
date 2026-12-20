import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ExecResult } from "../src/exec.ts";
import { type Call, cli, sh } from "./lite-helpers.ts";

const fixtures = fileURLToPath(new URL("../../source-brain/fixtures/", import.meta.url));
const product = join(fixtures, "checkout");
const samples = join(fixtures, "flows");
const read = (path: string) => readFileSync(join(samples, ...path.split("/")), "utf8");
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `fe-brain-${name}-`));

/** A folder of flows, apart from the product. */
function flows(change: Record<string, (text: string) => string> = {}): string {
  const dir = tmp("flows");
  cpSync(samples, dir, { recursive: true });
  for (const [path, edit] of Object.entries(change)) {
    writeFileSync(join(dir, ...path.split("/")), edit(read(path)));
  }
  return dir;
}

function commit(dir: string): void {
  for (const args of [
    ["init", "-q"],
    ["config", "core.autocrlf", "false"],
    ["add", "."],
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "base"],
  ]) {
    const r = sh("git", args, dir);
    if (r.status !== 0) throw new Error(r.stderr);
  }
}

const brain = (...args: string[]) => ["validate", "--source", "brain", ...args];
const dirs = (f: string, checkout = product) => ["--checkout", checkout, "--flows", f];

describe("flow-editor validate --source brain", () => {
  it("takes the flows folder and the product checkout as two inputs", () => {
    const r = cli(brain(...dirs(samples)), fixtures);
    expect(r.err).toBe("");
    expect(r.out).toContain("4 definition(s), 0 error(s)");
    expect(r.out).toMatch(/Tamma's own check: not run/);
    expect(r.code).toBe(0);
    expect(r.calls).toEqual([]);
  });

  it("reports an error with file:line:column and the flow it is in", () => {
    const dir = flows({
      "sample-check/1.0.1.json": (t) => t.replace('"port": "True"', '"port": "Maybe"'),
    });
    const r = cli(brain("--json", ...dirs(dir)), dir);
    expect(r.code).toBe(1);
    const report = JSON.parse(r.out);
    const file = report.files.find((f: { flow: string; file: string }) => /1\.0\.1/.test(f.file));
    expect(file.flow).toBe("sample-check");
    expect(file.issues).toContainEqual(
      expect.objectContaining({ code: "unknown-outcome", line: expect.any(Number) }),
    );
    expect(report.tamma).toEqual({ ran: false });
  });

  it("checks one file against the others in its folder without reporting on them", () => {
    const dir = flows({ "sample-build/1.0.0.json": (t) => t.replace('"Pick the', '"Choose the') });
    writeFileSync(join(dir, "sample-build", "0.0.1.json"), "{");
    const r = cli(brain("--checkout", product, join(dir, "sample-build", "1.1.0.json")), dir);
    expect(r.out).toContain("1 definition(s), 0 error(s)");
    expect(r.code).toBe(0);
  });

  it("takes a flow only where the cell looks: <flows folder>/<id>/<version>.json", () => {
    const dir = flows();
    for (const at of ["extra/sample-check", "sample-check/old"]) {
      cpSync(join(samples, "sample-check", "1.0.0.json"), join(dir, at, "1.0.0.json"));
    }
    const r = cli(brain(...dirs(dir)), dir);
    expect(r.code).toBe(1);
    for (const at of ["extra/sample-check", "sample-check/old"]) {
      const lines = r.out.split("\n").filter((l) => l.startsWith(join(at, "1.0.0.json")));
      expect(lines.filter((l) => l.includes("[path-mismatch]"))).toHaveLength(1);
    }
    expect(r.out).toContain("<flows folder>/<id>/<version>.json");
    expect(r.out).toContain("ok  ".concat(join("sample-check", "1.0.0.json")));
    // Nor does one in the wrong place count as a version another flow can start.
    rmSync(join(dir, "sample-check"), { recursive: true });
    const one = cli(brain(...dirs(dir), join(dir, "sample-build", "1.1.0.json")), dir);
    expect(one.out).toMatch(/1\.1\.0\.json.*\[unknown-flow\] .*sample-check/);
  });

  it("reports a published version whose file is gone", () => {
    const dir = flows();
    commit(dir);
    rmSync(join(dir, "sample-check", "1.0.0.json"));
    const r = cli(brain(...dirs(dir), "--base", "HEAD"), dir);
    expect(r.out).toMatch(/error \[version-bump\] .*sample-check@1\.0\.0/);
    expect(r.code).toBe(1);
  });

  it("takes what a revision holds as published", () => {
    const dir = flows();
    commit(dir);
    expect(cli(brain(...dirs(dir), "--base", "HEAD"), dir).code).toBe(0);
    writeFileSync(
      join(dir, "sample-check", "1.0.1.json"),
      read("sample-check/1.0.1.json").replace("900", "800"),
    );
    const r = cli(brain(...dirs(dir), "--base", "HEAD"), dir);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/1\.0\.1\.json:\d+:\d+: error \[version-bump\] .*published/);
    const wrong = cli(brain(...dirs(dir), "--base", "no-such-rev"), dir);
    expect(wrong.code).toBe(2);
    expect(wrong.err).toContain("no-such-rev");
  });

  it("compares one file with --shipped", () => {
    const dir = tmp("one");
    const r = cli(
      brain(
        "--checkout",
        product,
        "--shipped",
        join(samples, "sample-check", "1.0.1.json"),
        join(samples, "sample-check", "1.0.0.json"),
      ),
      dir,
    );
    expect(r.code).toBe(1);
    expect(r.out).toContain("not newer than the published 1.0.1");
  });

  it("does not let --shipped stand in for --base", () => {
    const dir = flows();
    commit(dir);
    const one = join(dir, "sample-check", "1.0.1.json");
    const shipped = ["--shipped", join(dir, "sample-check", "1.0.0.json")];
    for (const rev of ["HEAD", "no-such-rev"]) {
      const r = cli(brain("--checkout", product, ...shipped, "--base", rev, one), dir);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/--shipped.*--base/);
    }
    expect(cli(brain("--checkout", product, ...shipped, one), dir)).toMatchObject({ code: 0 });
  });

  it("says when it used the bundled contract, which lists only the shared activities", () => {
    const r = cli(brain("--flows", samples), fixtures);
    expect(r.out).toMatch(/bundled.*--checkout/);
    expect(r.out).toContain("[unknown-action]");
    expect(r.code).toBe(1);
  });

  it("refuses a checkout without the Brain contract, or with one it cannot use", () => {
    const empty = tmp("empty");
    const r = cli(brain(...dirs(samples, empty)), fixtures);
    expect(r.code).toBe(2);
    expect(r.err).toContain("brain-flow.schema.json");
    const root = tmp("tamma");
    cpSync(product, root, { recursive: true });
    writeFileSync(
      join(root, "apps", "tamma-elsa", "flows", "brain", "catalog", "activity-catalog.json"),
      "{}",
    );
    expect(cli(brain(...dirs(samples, root)), fixtures).code).toBe(2);
  });

  it("refuses options of another source, and a flows folder that is not there", () => {
    expect(cli(["validate", "--flows", "x", "y.json"], fixtures).code).toBe(2);
    expect(cli(["validate", "--source", "lite", "--tamma-check", "y.json"], fixtures).code).toBe(2);
    expect(cli(brain("--flows-bin", "x", "y.json"), fixtures).code).toBe(2);
    expect(cli(brain("--tamma-check", "--flows", samples), fixtures).err).toContain("--checkout");
    expect(cli(brain("--checkout", product), fixtures).code).toBe(2);
    const r = cli(brain("--flows", "nowhere"), fixtures);
    expect(r.code).toBe(2);
    expect(r.err).toContain("nowhere");
  });

  it("finds nothing to check is a wrong call, not a pass", () => {
    expect(cli(brain("--flows", tmp("none")), fixtures).code).toBe(2);
  });
});

describe("--tamma-check", () => {
  const FILES = [
    "sample-build/1.0.0.json",
    "sample-build/1.1.0.json",
    "sample-check/1.0.0.json",
    "sample-check/1.0.1.json",
  ];
  const PER_FILE = ["Passes_the_validator", "Every_sub_flow_range_resolves_to_a_version"];
  const HISTORY = "Each_flow_history_is_linear_and_every_change_has_the_bump_it_needs";
  // NUnit's own names: text a test is given has quotes, unless the test names itself.
  const WHOLE = [
    `${HISTORY}(&quot;definitions&quot;)`,
    "The_activity_catalog_is_current",
    "The_catalog_lists_the_activities_with_typed_inputs_and_outcomes_and_no_flows",
    "Every_safety_bound_names_a_real_input",
    "The_manifest_lists_where_each_flow_is_used",
  ];
  /** Tamma's tests also run on made-up flows of its own. */
  const SAMPLES = [
    `${HISTORY}(&quot;samples&quot;)`,
    ...PER_FILE.map((t) => `${t}(samples sample-limits/1.0.0.json)`),
  ];
  const all = [
    ...FILES.flatMap((f) => PER_FILE.map((t) => `${t}(definitions ${f})`)),
    ...WHOLE,
    ...SAMPLES,
  ];
  type Result = [name: string, outcome: string, message?: string];
  const trx = (results: Result[]) => {
    const n = (o: string) => results.filter((r) => r[1] === o).length;
    return `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<TestRun><Results>${results
      .map(
        ([name, outcome, message]) =>
          `<UnitTestResult testName="${name}" outcome="${outcome}" duration="00:00:01">${
            message ? `<Output><ErrorInfo><Message>${message}</Message></ErrorInfo></Output>` : ""
          }</UnitTestResult>`,
      )
      .join(
        "\n",
      )}</Results><ResultSummary outcome="Completed"><Counters total="${results.length}" executed="${
      n("Passed") + n("Failed")
    }" passed="${n("Passed")}" failed="${n("Failed")}" /></ResultSummary></TestRun>`;
  };
  const passed = all.map((n): Result => [n, "Passed"]);
  /** Stands in for `dotnet test`: writes its results where it was asked to. */
  const dotnet =
    (body: string | null, r: Partial<ExecResult> = {}) =>
    (c: Call): Partial<ExecResult> => {
      const dir = c.args[c.args.indexOf("--results-directory") + 1] as string;
      const name = /LogFileName=(.+)$/.exec(c.args[c.args.indexOf("--logger") + 1] ?? "")?.[1];
      if (body !== null) writeFileSync(join(dir, name as string), body);
      return r;
    };
  const run = (answer: (c: Call) => Partial<ExecResult>, ...more: string[]) =>
    cli(brain(...dirs(samples), "--tamma-check", ...more), fixtures, answer);

  it("runs Tamma's own command in the checkout, and reads what it did", () => {
    const r = run(dotnet(trx(passed)));
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]?.cmd).toBe("dotnet");
    expect(r.calls[0]?.args.slice(0, 4)).toEqual([
      "test",
      "apps/tamma-elsa/tests/Tamma.Activities.Tests",
      "--filter",
      "FullyQualifiedName~Tamma.Activities.Tests.BrainCell.BrainFlows.BrainFlowDefinitionFileTests",
    ]);
    expect(r.out).toContain(`Tamma's own check: ${all.length} test(s) passed`);
  });

  it("gives it the flows folder, wherever that is, and never lets it rewrite the catalog", () => {
    let env: Record<string, string> | undefined;
    run((c) => {
      env = c.env;
      return dotnet(trx(passed))(c);
    });
    expect(env).toMatchObject({
      TAMMA_FLOW_DEFINITIONS: samples.replace(/[\\/]$/, ""),
      TAMMA_UPDATE_BRAIN_FLOWS: "0",
    });
  });

  it("uses the dotnet it is given", () => {
    const r = run(dotnet(trx(passed)), "--dotnet", "/opt/net8/dotnet");
    expect(r.calls[0]?.cmd).toBe("/opt/net8/dotnet");
  });

  it("puts a failed test on the file it is about, and others on the checkout", () => {
    const results = passed.map((p): Result => {
      if (p[0] === `${PER_FILE[0]}(definitions sample-check/1.0.1.json)`)
        return [p[0], "Failed", "Expected &lt;empty&gt; &amp;amp; found\n  more"];
      return p[0] === WHOLE[1] ? [p[0], "Failed", "out of date"] : p;
    });
    const r = run(dotnet(trx(results), { status: 1 }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /sample-check.1\.0\.1\.json: error \[tamma Passes_the_validator\] Expected <empty> &amp; found/,
    );
    expect(r.out).toMatch(/error \[tamma The_activity_catalog_is_current\] out of date/);
    expect(r.out).toContain("2 error(s)");
  });

  it.each<[string, (c: Call) => Partial<ExecResult>, RegExp]>([
    [
      "the program is not there",
      () => ({ status: null, error: new Error("spawn dotnet ENOENT") }),
      /ENOENT/,
    ],
    ["the build fails", dotnet(null, { status: 1, stderr: "error CS1002" }), /CS1002/],
    ["it passes and leaves no results", dotnet(null), /no results/],
    ["no test matches the filter", dotnet(trx([])), /no test/],
    ["its results are not a report", dotnet("<html>"), /read/],
    ["it exits 1 without a failed test", dotnet(trx(passed), { status: 1 }), /exit code 1/],
    [
      "it exits 0 with a failed test",
      dotnet(trx([...passed.slice(1), [all[0] as string, "Failed", "x"]])),
      /exit code 0/,
    ],
    ["it is stopped", dotnet(trx(passed), { status: null }), /stopped/],
    [
      "a test was skipped",
      dotnet(trx([...passed.slice(1), [all[0] as string, "NotExecuted"]])),
      /Passes_the_validator\(definitions sample-build\/1\.0\.0\.json\)/,
    ],
    [
      "a file has no tests",
      dotnet(trx(passed.filter((p) => !p[0].includes("sample-check/1.0.1")))),
      /sample-check\/1\.0\.1/,
    ],
    [
      "only its own flows were tested",
      dotnet(trx(passed.filter((p) => !p[0].includes("definitions")))),
      /definitions sample-build/,
    ],
  ])("is an error, not a pass, when %s", (_, answer, why) => {
    const r = run(answer);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Tamma's own check did not run in full/);
    expect(r.out).toMatch(why);
    expect(r.out).not.toMatch(/test\(s\) passed/);
  });

  it.each(WHOLE)("is an error, not a pass, when this test is missing or skipped: %s", (name) => {
    for (const results of [
      passed.filter((p) => p[0] !== name),
      passed.map((p): Result => (p[0] === name ? [name, "NotExecuted"] : p)),
    ]) {
      const r = run(dotnet(trx(results)));
      expect(r.code).toBe(1);
      expect(r.out).toContain("did not run in full");
      expect(r.out).toContain(name.replaceAll("&quot;", '"'));
    }
  });

  it("is an error when any other test it matched was skipped", () => {
    const r = run(dotnet(trx([...passed, ["Some_later_test(a: 1)", "NotExecuted"]])));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/did not run in full.*Some_later_test/);
  });

  it("says which files are not where it looks: <flows folder>/<id>/<version>.json", () => {
    const dir = flows();
    cpSync(join(dir, "sample-check", "1.0.0.json"), join(dir, "loose.json"));
    const r = cli(
      brain("--checkout", product, "--flows", dir, "--tamma-check", join(dir, "loose.json")),
      dir,
      dotnet(trx(passed)),
    );
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/loose\.json: error \[tamma did-not-run\] .*<id>\/<version>\.json/);
    expect(r.out).not.toMatch(/test\(s\) passed/);
    expect(r.calls).toEqual([]);
  });

  it("checks one flows folder at a time", () => {
    const [one, two] = [flows(), flows()];
    const r = cli(
      brain(
        "--checkout",
        product,
        "--tamma-check",
        join(one, "sample-check", "1.0.0.json"),
        join(two, "sample-check", "1.0.1.json"),
      ),
      one,
      dotnet(trx(passed)),
    );
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/did not run in full.*one flows folder/);
    expect(r.calls).toEqual([]);
  });
});
