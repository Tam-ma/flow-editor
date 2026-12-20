import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  compareVersions,
  type IssueCode,
  type LocatedIssue,
  parseVersion,
  type SourceAdapter,
  U32_MAX,
  type ValidationContext,
  validateText,
} from "@flow-editor/core";
import { desktopAdapter, desktopCatalog, pathParts } from "@flow-editor/source-desktop";

export interface CliIO {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: string;
}

const USAGE = `usage: flow-editor validate [--source desktop] [--engine N] [--shipped <file>] [--json] <file|folder>...

Checks flow definitions: schema, actions, reachability, outcomes, code floors, version and engine
rules. A folder is searched for *.json definitions (schema and catalog files are skipped).

Versions: a definition at <id>/<version>.json is checked against the highest earlier version in
the same folder. --shipped <file> gives the baseline instead, for one flow (it must name the same
flow id). Sub-flow calls are checked against the definitions given. --engine N checks against
engine N instead of the one the source runs today. A flow with any version that fails would be
turned off by the runtime, and the report says so.

Exit code 1 when any definition has an error, 2 on a wrong call.`;

const SOURCES: Record<string, { adapter: SourceAdapter<unknown>; ctx: ValidationContext }> = {
  desktop: {
    adapter: desktopAdapter as SourceAdapter<unknown>,
    ctx: { catalog: desktopCatalog },
  },
};

const SKIP = /(\.schema\.json|catalog[^/\\]*\.json)$/;

function definitionFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".json") && !SKIP.test(f))
    .sort()
    .map((f) => join(path, f));
}

interface Loaded {
  file: string;
  text: string;
  id?: string;
  version?: string;
}

function load(adapter: SourceAdapter<unknown>, file: string): Loaded {
  const text = readFileSync(file, "utf8");
  const doc = adapter.parse(text).doc as Record<string, unknown> | null;
  const id = typeof doc?.id === "string" ? doc.id : undefined;
  const version = typeof doc?.version === "string" ? doc.version : undefined;
  return { file, text, ...(id ? { id } : {}), ...(version ? { version } : {}) };
}

/** The highest version below `x` among the files in `x`'s own folder that define the same flow. */
function previousVersion(x: Loaded, all: Loaded[]): Loaded | undefined {
  if (!x.id || !x.version || !parseVersion(x.version)) return undefined;
  const v = x.version;
  return all
    .filter(
      (y) =>
        y !== x &&
        dirname(y.file) === dirname(x.file) &&
        y.id === x.id &&
        y.version !== undefined &&
        parseVersion(y.version) !== null &&
        compareVersions(y.version, v) < 0,
    )
    .sort((a, b) => compareVersions(a.version as string, b.version as string))
    .at(-1);
}

/** Runs the CLI; returns the exit code. */
export function run(argv: string[], io: CliIO): number {
  const [command, ...rest] = argv;
  if (command !== "validate") {
    io.err(USAGE);
    return 2;
  }
  let source = "desktop";
  let shipped: string | undefined;
  let json = false;
  let engine: number | undefined;
  const paths: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--source") source = rest[++i] ?? "";
    else if (a === "--shipped") shipped = rest[++i];
    else if (a === "--json") json = true;
    else if (a === "--engine") {
      const raw = rest[++i] ?? "";
      const n = /^[1-9]\d*$/.test(raw) ? Number(raw) : Number.NaN;
      if (!(n <= U32_MAX)) {
        io.err("--engine takes a whole number of 1 or more");
        return 2;
      }
      engine = n;
    } else if (a.startsWith("--")) {
      io.err(`unknown option ${a}\n${USAGE}`);
      return 2;
    } else paths.push(a);
  }
  const chosen = SOURCES[source];
  if (!chosen) {
    io.err(`unknown source ${source} (known: ${Object.keys(SOURCES).join(", ")})`);
    return 2;
  }
  if (paths.length === 0) {
    io.err(USAGE);
    return 2;
  }
  const { adapter } = chosen;
  const files = paths.flatMap((p) => definitionFiles(resolve(io.cwd, p)));
  const loaded = files.map((f) => load(adapter, f));

  let baseline: Loaded | undefined;
  if (shipped !== undefined) {
    if (loaded.length !== 1) {
      io.err("--shipped compares one definition: give exactly one file");
      return 2;
    }
    baseline = load(adapter, resolve(io.cwd, shipped));
    if (!baseline.id) {
      io.err(`--shipped ${shipped} is not a flow definition that can be read`);
      return 2;
    }
    if (baseline.id !== loaded[0]?.id) {
      io.err(`--shipped ${shipped} is another flow (${baseline.id}, not ${loaded[0]?.id ?? "?"})`);
      return 2;
    }
  }

  const knownFlows = new Map<string, string[]>();
  for (const x of loaded) {
    if (x.id && x.version) knownFlows.set(x.id, [...(knownFlows.get(x.id) ?? []), x.version]);
  }

  const report: { file: string; flow?: string; issues: LocatedIssue[] }[] = [];
  for (const x of loaded) {
    const prev = baseline ?? previousVersion(x, loaded);
    const ctx: ValidationContext = {
      ...chosen.ctx,
      knownFlows,
      file: x.file,
      ...(engine !== undefined ? { engine } : {}),
      ...(prev ? { shipped: prev.text } : {}),
    };
    report.push({
      file: relative(io.cwd, x.file) || basename(x.file),
      ...(flowOf(x) ? { flow: flowOf(x) } : {}),
      issues: validateText(adapter, x.text, ctx).issues,
    });
  }
  const errors = report.reduce(
    (n, r) => n + r.issues.filter((i) => i.severity === "error").length,
    0,
  );
  const off = [
    ...new Set(
      report
        .filter(
          (r) =>
            r.flow && r.issues.some((i) => i.severity === "error" && LOAD_FAILURES.has(i.code)),
        )
        .map((r) => r.flow as string),
    ),
  ].sort();
  if (json) io.out(JSON.stringify({ errors, off, files: report }, null, 2));
  else {
    for (const r of report) {
      if (r.issues.length === 0) io.out(`ok  ${r.file}`);
      for (const i of r.issues) {
        io.out(`${r.file}:${i.line ?? 1}:${i.column ?? 1}: ${i.severity} [${i.code}] ${i.message}`);
      }
    }
    for (const id of off) io.out(`flow ${id} would be turned off: a version fails to load`);
    io.out(`${files.length} definition(s), ${errors} error(s)`);
  }
  return errors > 0 ? 1 : 0;
}

/** The flow a file belongs to: its folder's id in Desktop's layout, else the id it declares. */
function flowOf(x: Loaded): string | undefined {
  return pathParts(x.file)?.id ?? x.id;
}

/**
 * Issues the runtime loader refuses a definition for (which turn the whole flow off). Others, such
 * as a version bump that is too small or a loosened floor (the code clamps it), are for review.
 */
const LOAD_FAILURES = new Set<IssueCode>([
  "parse",
  "schema",
  "path-mismatch",
  "needs-newer-engine",
  "unknown-action",
  "bad-params",
  "duplicate-step",
  "format",
  "unsupported-kind",
  "no-entry",
]);
