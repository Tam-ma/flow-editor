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
const DEFINITIONS = ["apps", "tamma-elsa", "flows", "brain", "definitions"];
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `fe-brain-${name}-`));

/** A folder of flows apart from the product, as it will be. */
function flows(change: Record<string, (text: string) => string> = {}): string {
  const dir = tmp("flows");
  cpSync(samples, dir, { recursive: true });
  for (const [path, edit] of Object.entries(change)) {
    writeFileSync(join(dir, ...path.split("/")), edit(read(path)));
  }
  return dir;
}

/** A product checkout that still holds its flows, as today. */
function whole(): { root: string; definitions: string } {
  const root = tmp("tamma");
  cpSync(product, root, { recursive: true });
  const definitions = join(root, ...DEFINITIONS);
  cpSync(samples, definitions, { recursive: true });
  return { root, definitions };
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
    rmSync(join(dir, "published.lock.json"));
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
    const r = cli(brain("--checkout", product, join(dir, "sample-build", "1.1.0.json")), dir);
    expect(r.out).toContain("1 definition(s), 0 error(s)");
    expect(r.code).toBe(0);
  });

  it("holds published versions to the lock beside the flows", () => {
    const dir = flows({ "sample-build/1.0.0.json": (t) => t.replace('"Pick the', '"Choose the') });
    const r = cli(brain(...dirs(dir)), dir);
    expect(r.out).toMatch(/1\.0\.0\.json:\d+:\d+: error \[version-bump\] .*published/);
    expect(r.code).toBe(1);
  });

  it("reports a published version whose file is gone", () => {
    const dir = flows();
    rmSync(join(dir, "sample-check", "1.0.0.json"));
    const r = cli(brain(...dirs(dir)), dir);
    expect(r.out).toMatch(/error \[version-bump\] .*sample-check@1\.0\.0/);
    expect(r.code).toBe(1);
  });

  it("refuses a lock it cannot read, rather than check without it", () => {
    const dir = flows({ "published.lock.json": () => "{" });
    const r = cli(brain(...dirs(dir)), dir);
    expect(r.code).toBe(2);
    expect(r.err).toContain("published.lock.json");
  });

  it("takes what a revision holds as published", () => {
    const dir = flows();
    rmSync(join(dir, "published.lock.json"));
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

  it("does not let --shipped stand in for --base or the lock", () => {
    const dir = flows();
    commit(dir);
    const one = join(dir, "sample-check", "1.0.1.json");
    const shipped = ["--shipped", join(dir, "sample-check", "1.0.0.json")];
    for (const rev of ["HEAD", "no-such-rev"]) {
      const r = cli(brain("--checkout", product, ...shipped, "--base", rev, one), dir);
      expect(r.code).toBe(2);
      expect(r.err).toMatch(/--shipped.*--base/);
    }
    const with_ = (...more: string[]) =>
      cli(brain("--checkout", product, ...shipped, ...more, one), dir);
    expect(with_()).toMatchObject({ code: 0 });
    writeFileSync(one, read("sample-check/1.0.1.json").replace("900", "800"));
    for (const r of [with_(), with_("--flows", dir)]) {
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/error \[version-bump\] .*published\.lock\.json/);
    }
  });

  it("holds files to --base and to the lock, each on its own", () => {
    const dir = flows();
    commit(dir);
    expect(cli(brain(...dirs(dir), "--base", "HEAD"), dir).code).toBe(0);
    const lock = JSON.parse(readFileSync(join(dir, "published.lock.json"), "utf8"));
    lock["sample-check@1.0.1"] = "0".repeat(64);
    writeFileSync(join(dir, "published.lock.json"), JSON.stringify(lock));
    const r = cli(brain(...dirs(dir), "--base", "HEAD"), dir);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/1\.0\.1\.json:.*error \[version-bump\] .*published\.lock\.json/);
  });

  it("refuses a new version the lock beside it does not have, as Tamma's test does", () => {
    const dir = flows();
    const next = read("sample-check/1.0.1.json")
      .replace('"tamma:flowVersion": "1.0.1"', '"tamma:flowVersion": "1.0.2"')
      .replace('"version": 2', '"version": 3')
      .replace("900", "800");
    writeFileSync(join(dir, "sample-check", "1.0.2.json"), next);
    const r = cli(brain(...dirs(dir)), dir);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/1\.0\.2\.json:.*error \[version-bump\] .*not in published\.lock\.json/);
    rmSync(join(dir, "published.lock.json"));
    expect(cli(brain(...dirs(dir)), dir).code).toBe(0);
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
    const { root } = whole();
    writeFileSync(
      join(root, ...DEFINITIONS.slice(0, -1), "catalog", "activity-catalog.json"),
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
  const KEYS = [
    "sample-build@1.0.0",
    "sample-build@1.1.0",
    "sample-check@1.0.0",
    "sample-check@1.0.1",
  ];
  const PER_FILE = [
    "Matches_the_published_schema",
    "Loads_in_Elsa_and_names_only_registered_activities",
    "Declares_at_least_the_engine_its_activities_and_inputs_need",
    "Every_sub_flow_range_resolves_to_a_shipped_version",
  ];
  const WHOLE = [
    "Each_flow_history_is_linear_and_every_change_has_the_bump_it_needs",
    "Published_versions_are_immutable",
    "Every_flow_the_bridge_starts_has_a_definition_file",
    "The_cell_embeds_exactly_the_files_in_the_source_tree",
    "The_activity_catalog_is_current",
    "The_release_manifest_is_current",
    "The_catalog_lists_every_activity_the_files_use_with_typed_inputs_and_outcomes",
    "Every_safety_bound_names_a_real_input",
    "The_seeder_stamps_every_row_with_its_file_version_and_engine",
    "The_seeder_loads_every_version_never_republishes_an_older_one_and_skips_versions_for_a_newer_engine",
    "A_forced_seed_from_an_older_cell_never_publishes_below_a_newer_version",
    "A_start_never_runs_an_unpublished_studio_draft",
    "Only_the_versions_that_list_a_pool_are_seeded_in_it",
    "The_parked_run_sweep_leaves_a_run_whose_child_needs_a_newer_cell",
    "A_run_reports_its_flow_id_and_version_on_directives_and_events",
    "A_run_keeps_its_version_and_its_sub_flow_pins_after_a_newer_version_is_published",
    "A_run_pinned_to_a_version_that_needs_a_newer_cell_is_refused_untouched_and_resumes_on_one",
    "A_start_skips_a_published_version_this_cell_cannot_run",
    "The_release_manifest_lists_every_shipped_flow_version",
  ];
  const all = [...KEYS.flatMap((k) => PER_FILE.map((t) => `${t}(${k})`)), ...WHOLE];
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
  const run = (answer: (c: Call) => Partial<ExecResult>, ...more: string[]) => {
    const { root, definitions } = whole();
    return cli(
      brain("--checkout", root, "--flows", definitions, "--tamma-check", ...more),
      root,
      answer,
    );
  };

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
      "FullyQualifiedName~Tamma.Activities.Tests.BrainCell.BrainFlows",
    ]);
    expect(r.out).toContain(`Tamma's own check: ${all.length} test(s) passed`);
  });

  it("never lets the run rewrite the lock or the catalog", () => {
    let env: Record<string, string> | undefined;
    run((c) => {
      env = c.env;
      return dotnet(trx(passed))(c);
    });
    expect(env).toMatchObject({ TAMMA_UPDATE_BRAIN_FLOWS: "0" });
  });

  it("uses the dotnet it is given", () => {
    const r = run(dotnet(trx(passed)), "--dotnet", "/opt/net8/dotnet");
    expect(r.calls[0]?.cmd).toBe("/opt/net8/dotnet");
  });

  it("puts a failed test on the file it is about, and others on the checkout", () => {
    const results = passed.map((p): Result => {
      if (p[0] === `${PER_FILE[0]}(sample-check@1.0.1)`)
        return [p[0], "Failed", "Expected &lt;empty&gt; &amp;amp; found\n  more"];
      return p[0] === WHOLE[1] ? [p[0], "Failed", "not locked"] : p;
    });
    const r = run(dotnet(trx(results), { status: 1 }));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /sample-check.1\.0\.1\.json: error \[tamma Matches_the_published_schema\] Expected <empty> &amp; found/,
    );
    expect(r.out).toMatch(/error \[tamma Published_versions_are_immutable\] not locked/);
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
      /Matches_the_published_schema\(sample-build@1\.0\.0\)/,
    ],
    [
      "a file has no tests",
      dotnet(trx(passed.filter((p) => !p[0].includes("sample-check@1.0.1")))),
      /sample-check@1\.0\.1/,
    ],
    [
      "the lock was not tested",
      dotnet(trx(passed.filter((p) => p[0] !== WHOLE[1]))),
      /Published_versions_are_immutable/,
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
      expect(r.out).toContain(name);
    }
  });

  it("is an error when any other test it matched was skipped", () => {
    const r = run(dotnet(trx([...passed, ["Some_later_test(a: 1)", "NotExecuted"]])));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/did not run in full.*Some_later_test/);
  });

  it("says that it does not look at flows outside the checkout", () => {
    const { root } = whole();
    const r = cli(brain(...dirs(samples, root), "--tamma-check"), root, dotnet(trx(passed)));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/1\.0\.0\.json: error \[tamma did-not-run\] .*definitions/);
    expect(r.out).not.toMatch(/test\(s\) passed/);
  });
});
