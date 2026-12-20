import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Exec, ExecResult } from "./exec.ts";

const PROJECT = "apps/tamma-elsa/tests/Tamma.Activities.Tests";
const FILTER =
  "FullyQualifiedName~Tamma.Activities.Tests.BrainCell.BrainFlows.BrainFlowDefinitionFileTests";
/** Names the folder of flows its tests run on, next to the made-up ones they have. */
const FOLDER_VARIABLE = "TAMMA_FLOW_DEFINITIONS";

/** The tests Tamma has for each flow file, named `<test>(definitions <id>/<version>.json)`. */
const PER_FILE = ["Passes_the_validator", "Every_sub_flow_range_resolves_to_a_version"];
/**
 * Its tests of all the files together, and of the catalog this editor reads. Each must run: a name
 * that is gone is a check that was lost, or one to rename here.
 */
const TOGETHER = [
  'Each_flow_history_is_linear_and_every_change_has_the_bump_it_needs("definitions")',
  "The_activity_catalog_is_current",
  "The_catalog_lists_the_activities_with_typed_inputs_and_outcomes_and_no_flows",
  "Every_safety_bound_names_a_real_input",
  "The_manifest_lists_where_each_flow_is_used",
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
  /** What it was given, such as `definitions <id>/<version>.json`. */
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
export function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

const firstLine = (s: string) =>
  s.trim().split(/\r?\n/)[0]?.trim() || "it failed without a message";

/**
 * Runs Tamma's own tests of flow files in its checkout `root`, on the one flows folder there is. They
 * check the files that are in it as `at` says, so one that is elsewhere is reported as not checked.
 * The run counts only when its results can be read, its exit code agrees with them, and every test
 * that matters for the files given ran.
 */
export function runTammaTests(
  exec: Exec,
  root: string,
  dotnet: string,
  folders: readonly string[],
  files: readonly { file: string; at: string }[],
): TammaReport {
  const report: TammaReport = {
    tests: 0,
    failed: 0,
    incomplete: [],
    files: files.map(() => []),
    other: [],
  };
  const [folder] = folders;
  if (folder === undefined || folders.length > 1) {
    report.incomplete.push(
      folders.length ? "it checks one flows folder at a time" : "the files are in no flows folder",
    );
    return report;
  }
  const own = new Map<string, number>();
  files.forEach(({ file, at }, i) => {
    if (real(join(folder, ...at.split("/"))) === real(file)) own.set(`definitions ${at}`, i);
    else {
      report.files[i]?.push({
        test: "did-not-run",
        message: "Tamma only checks a file that is at <flows folder>/<id>/<version>.json",
      });
    }
  });
  if (own.size < files.length) {
    report.incomplete.push(`${files.length - own.size} file(s) are not where it looks`);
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
          [FOLDER_VARIABLE]: folder,
          // Only checks: with 1, these tests would rewrite the catalog.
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
    ...[...own.keys()].flatMap((of) => PER_FILE.map((test) => `${test}(${of})`)),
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
