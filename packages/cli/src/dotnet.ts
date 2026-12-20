import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAIN_DIR } from "@flow-editor/source-brain";
import type { Exec, ExecResult } from "./exec.ts";

const PROJECT = "apps/tamma-elsa/tests/Tamma.Activities.Tests";
const FILTER = "FullyQualifiedName~Tamma.Activities.Tests.BrainCell.BrainFlows";
const DEFINITIONS = `${BRAIN_DIR}/definitions`;

/** The tests Tamma has for each flow file, named `<test>(<id>@<version>)`. */
const PER_FILE = [
  "Matches_the_published_schema",
  "Loads_in_Elsa_and_names_only_registered_activities",
  "Declares_at_least_the_engine_its_activities_and_inputs_need",
  "Every_sub_flow_range_resolves_to_a_shipped_version",
];
/**
 * Its tests of all the files together, of what is generated from them, and of the cell that loads
 * them. Each must run: a name that is gone is a check that was lost, or one to rename here.
 */
const TOGETHER = [
  // BrainFlowDefinitionFileTests
  "Each_flow_history_is_linear_and_every_change_has_the_bump_it_needs",
  "Published_versions_are_immutable",
  "Every_flow_the_bridge_starts_has_a_definition_file",
  "The_cell_embeds_exactly_the_files_in_the_source_tree",
  "The_activity_catalog_is_current",
  "The_release_manifest_is_current",
  "The_catalog_lists_every_activity_the_files_use_with_typed_inputs_and_outcomes",
  "Every_safety_bound_names_a_real_input",
  // BrainFlowVersioningBridgeTests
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

export interface TammaFinding {
  /** The test that failed, or `did-not-run`. */
  test: string;
  message: string;
}

export interface TammaReport {
  /** How many tests ran, and how many of those failed. */
  tests: number;
  failed: number;
  /** Why the run does not count as a whole check; empty when it does. */
  incomplete: string[];
  /** What failed for each file given. */
  files: TammaFinding[][];
  /** What failed for no file given. */
  other: TammaFinding[];
}

interface TestResult {
  /** The test's method, without its class. */
  test: string;
  /** What it was given, as `<id>@<version>`. */
  of: string | undefined;
  outcome: string;
  message: string;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Each reference once, so an escaped `&amp;lt;` stays `&lt;`. */
const unescapeXml = (s: string) =>
  s.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(lt|gt|amp|quot|apos));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? all;
    const code = hex ? Number.parseInt(hex, 16) : Number(dec);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** The attributes of the tag that starts at `start`, and where the tag ends. */
function readTag(xml: string, start: number): { attributes: Map<string, string>; end: number } {
  const attributes = new Map<string, string>();
  let i = start;
  while (i < xml.length && xml[i] !== ">") {
    if (xml[i] !== '"') {
      i++;
      continue;
    }
    const close = xml.indexOf('"', i + 1);
    if (close < 0) return { attributes, end: -1 };
    const name = /([\w:]+)=$/.exec(xml.slice(Math.max(start, i - 64), i))?.[1];
    if (name) attributes.set(name, unescapeXml(xml.slice(i + 1, close)));
    i = close + 1;
  }
  return { attributes, end: i < xml.length ? i : -1 };
}

/** The results in a TRX file, as `dotnet test` writes it; null when it is not one. */
function readTrx(xml: string): { results: TestResult[]; outcome: string | undefined } | null {
  if (!xml.includes("<TestRun") || !xml.trimEnd().endsWith("</TestRun>")) return null;
  const results: TestResult[] = [];
  const open = "<UnitTestResult ";
  for (let at = xml.indexOf(open); at >= 0; at = xml.indexOf(open, at + 1)) {
    const { attributes, end } = readTag(xml, at);
    const name = attributes.get("testName");
    const outcome = attributes.get("outcome");
    if (end < 0 || name === undefined || outcome === undefined) return null;
    let message = "";
    if (xml[end - 1] !== "/") {
      const close = xml.indexOf("</UnitTestResult>", end);
      if (close < 0) return null;
      const from = xml.indexOf("<Message>", end);
      const to = xml.indexOf("</Message>", from);
      if (from >= 0 && from < close && to >= 0 && to < close) {
        message = unescapeXml(xml.slice(from + "<Message>".length, to));
      }
    }
    const paren = name.indexOf("(");
    const method = paren < 0 ? name : name.slice(0, paren);
    results.push({
      test: method.slice(method.lastIndexOf(".") + 1),
      of: paren >= 0 && name.endsWith(")") ? name.slice(paren + 1, -1) : undefined,
      outcome,
      message,
    });
  }
  const summary = xml.indexOf("<ResultSummary ");
  if (summary < 0) return null;
  return { results, outcome: readTag(xml, summary).attributes.get("outcome") };
}

/** Why a run failed before it had results. `dotnet` prints build errors to its output. */
function whyNot(r: ExecResult): string {
  if (r.error) return r.error.message;
  if (r.status === null) return "it was stopped";
  const lines = (r.stderr.trim() || r.stdout.trim()).split(/\r?\n/);
  const errors = lines.filter((l) => /\berror\b/i.test(l));
  const tail = [...new Set((errors.length ? errors : lines).map((l) => l.trim()))].slice(-5);
  return [`exit code ${r.status}`, ...tail.filter(Boolean)].join(" | ");
}

/** A path as the file system knows it, so two names of one file are equal. */
function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

const firstLine = (s: string) =>
  s.trim().split(/\r?\n/)[0]?.trim() || "it failed without a message";

/**
 * Runs Tamma's own tests of its flow files in its checkout `root`. They check the files in the
 * checkout and no others, so a file that is elsewhere is reported as not checked. The run counts
 * only when its results can be read, its exit code agrees with them, and every test that matters
 * for the files given ran.
 */
export function runTammaTests(
  exec: Exec,
  root: string,
  dotnet: string,
  files: readonly { file: string; tag: string }[],
): TammaReport {
  const report: TammaReport = {
    tests: 0,
    failed: 0,
    incomplete: [],
    files: files.map(() => []),
    other: [],
  };
  const own = new Map<string, number>();
  files.forEach(({ file, tag }, i) => {
    const there = join(root, ...DEFINITIONS.split("/"), ...tag.split("@"));
    if (real(`${there}.json`) === real(file)) own.set(tag, i);
    else {
      report.files[i]?.push({
        test: "did-not-run",
        message: `Tamma only checks the flows in its own ${DEFINITIONS}, and this file is not there`,
      });
    }
  });
  if (own.size < files.length) {
    report.incomplete.push(`${files.length - own.size} file(s) are not in ${DEFINITIONS}`);
  }
  if (own.size === 0) return report;

  const dir = mkdtempSync(join(tmpdir(), "flow-editor-tamma-"));
  try {
    const name = "brain-flows.trx";
    const r = exec(
      dotnet,
      [
        "test",
        PROJECT,
        "--filter",
        FILTER,
        "--logger",
        `trx;LogFileName=${name}`,
        "--results-directory",
        dir,
      ],
      {
        cwd: root,
        env: {
          // Only checks: with 1, these tests would rewrite the catalog, the manifest and the lock.
          TAMMA_UPDATE_BRAIN_FLOWS: "0",
          // Leaves no build server running.
          MSBUILDDISABLENODEREUSE: "1",
          UseSharedCompilation: "false",
          DOTNET_CLI_TELEMETRY_OPTOUT: "1",
          DOTNET_NOLOGO: "1",
        },
      },
    );
    let xml: string | undefined;
    try {
      xml = readFileSync(join(dir, name), "utf8");
    } catch {
      // no results: said below
    }
    if (r.error || r.status === null) report.incomplete.push(whyNot(r));
    else if (xml === undefined) {
      report.incomplete.push(r.status === 0 ? "it left no results" : whyNot(r));
    } else readResults(xml, r.status, own, report);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return report;
}

function readResults(
  xml: string,
  status: number,
  own: ReadonlyMap<string, number>,
  report: TammaReport,
): void {
  const read = readTrx(xml);
  if (!read) {
    report.incomplete.push("its results cannot be read");
    return;
  }
  const ran = read.results.filter((t) => t.outcome === "Passed" || t.outcome === "Failed");
  if (ran.length === 0) {
    report.incomplete.push("no test ran");
    return;
  }
  const failed = ran.filter((t) => t.outcome === "Failed");
  report.tests = ran.length;
  report.failed = failed.length;
  for (const t of failed) {
    const at = t.of === undefined ? undefined : own.get(t.of);
    const finding = { test: t.test, message: firstLine(t.message) };
    if (at !== undefined) report.files[at]?.push(finding);
    else {
      const of = t.of === undefined ? "" : `${t.of}: `;
      report.other.push({ ...finding, message: `${of}${finding.message}` });
    }
  }
  const nameOf = (t: TestResult) => (t.of === undefined ? t.test : `${t.test}(${t.of})`);
  const names = new Set(ran.map(nameOf));
  const needed = [
    ...[...own.keys()].flatMap((tag) => PER_FILE.map((test) => `${test}(${tag})`)),
    ...TOGETHER,
  ];
  const missing = needed.filter((n) => !names.has(n));
  const some = (what: string, all: string[]) => {
    if (!all.length) return;
    const more = all.length > 3 ? ` and ${all.length - 3} more` : "";
    report.incomplete.push(`${what} ${all.slice(0, 3).join(", ")}${more}`);
  };
  some("it did not run", missing);
  // Whatever else the filter found counts too, such as a test that is newer than this list.
  const skipped = read.results.filter((t) => !ran.includes(t)).map(nameOf);
  some(
    "it skipped",
    skipped.filter((n) => !missing.includes(n)),
  );
  if ((status === 0) !== (failed.length === 0)) {
    report.incomplete.push(
      failed.length
        ? "exit code 0 with a failed test"
        : `exit code ${status} without a failed test`,
    );
  } else if (!failed.length && read.outcome !== "Completed" && read.outcome !== "Passed") {
    report.incomplete.push(`the run ended as ${read.outcome ?? "unknown"}`);
  }
}
