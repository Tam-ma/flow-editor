import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
  type ActionCatalog,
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
import {
  compareLiteVersions,
  liteAdapter,
  liteCatalog,
  packTag,
  parseLiteVersion,
  pinnedContract,
  validatePack,
} from "@flow-editor/source-lite";
import { readLiteContract } from "@flow-editor/source-lite/node";

export interface ExecResult {
  /** The exit code; null when the process did not start or was killed. */
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export interface CliIO {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: string;
  /** Runs a program with arguments (never through a shell); tests give a fake one. */
  exec?: (cmd: string, args: string[], opts: { cwd: string }) => ExecResult;
}

const USAGE = `usage: flow-editor validate [--source desktop|lite] [--engine N] [--shipped <file>] [--json]
                          [--checkout <tamma-brain> [--flows-bin <path>]] [--base <rev>] <file|folder>...

Checks flow definitions: schema, actions, reachability, outcomes, code floors, version and engine
rules. A folder is searched for *.json definitions (schema and catalog files are skipped).

Versions: a definition is checked against the highest earlier version among the files given in
the same folder (Desktop: <id>/<version>.json; Lite: every earlier version of the same pack).
--shipped <file> gives the baseline instead, for one flow (it must name the same flow id).
Sub-flow calls are checked against the definitions given. --engine N checks against engine N
instead of the one the source runs today. A Desktop flow with any version that fails would be
turned off by the runtime, and the report says so.

Lite (--source lite): a file is a pack; each of its workflows is a flow, <pack_id>/<workflow_id>.
  --base <rev>       a pack file whose bytes are the same at git revision <rev> is published:
                     its own version rules are not checked again (as tamma-brain-flows does).
  --checkout <dir>   a tamma-brain checkout: read the Lite schema and catalog from it, and also
                     run its own checks, \`tamma-brain-flows validate\` and \`versions --base <rev>\`
                     (cargo run -p tamma-brain-flows, or --flows-bin), next to the editor's.
                     <rev> is --base, or origin/main.

Exit code 1 when any definition has an error, 2 on a wrong call.`;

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
  doc: unknown;
  id?: string;
  version?: string;
}

interface Source {
  adapter: SourceAdapter<unknown>;
  /** The id and version a document declares. */
  identify(doc: unknown): { id?: string; version?: string };
  compare(a: string, b: string): number | null;
  flowOf(x: Loaded): string | undefined;
}

const SOURCES: Record<string, Source> = {
  desktop: {
    adapter: desktopAdapter as SourceAdapter<unknown>,
    identify(doc) {
      const d = doc as Record<string, unknown> | null;
      return {
        ...(typeof d?.id === "string" ? { id: d.id } : {}),
        ...(typeof d?.version === "string" ? { version: d.version } : {}),
      };
    },
    compare: (a, b) => (parseVersion(a) && parseVersion(b) ? compareVersions(a, b) : null),
    // The flow a file belongs to: its folder's id in Desktop's layout, else the id it declares.
    flowOf: (x) => pathParts(x.file)?.id ?? x.id,
  },
  lite: {
    adapter: liteAdapter(0) as SourceAdapter<unknown>,
    identify: packTag,
    compare(a, b) {
      const va = parseLiteVersion(a);
      const vb = parseLiteVersion(b);
      return va && vb ? compareLiteVersions(va, vb) : null;
    },
    flowOf: (x) => x.id,
  },
};

function load(source: Source, file: string): Loaded {
  const text = readFileSync(file, "utf8");
  const doc = source.adapter.parse(text).doc;
  return { file, text, doc, ...source.identify(doc) };
}

/** The versions of `x`'s flow below its own among `all`, oldest first (Desktop: same folder only). */
function earlier(source: Source, x: Loaded, all: Loaded[], sameFolder: boolean): Loaded[] {
  if (!x.id || !x.version) return [];
  const v = x.version;
  return all
    .filter(
      (y) =>
        y !== x &&
        (!sameFolder || dirname(y.file) === dirname(x.file)) &&
        y.id === x.id &&
        y.version !== undefined &&
        (source.compare(y.version, v) ?? 0) < 0,
    )
    .sort((a, b) => source.compare(a.version as string, b.version as string) ?? 0);
}

function defaultExec(cmd: string, args: string[], opts: { cwd: string }): ExecResult {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    ...(r.error ? { error: r.error } : {}),
  };
}

/** A finding of tamma-brain's own checks, as the report shows it. */
interface ToolFinding {
  check: "validate" | "versions";
  code: string;
  message: string;
  pack?: string;
  workflow?: string;
  pointer?: string;
}

interface FileReport {
  file: string;
  flow?: string;
  issues: LocatedIssue[];
  tammaBrain?: ToolFinding[];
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
  let checkout: string | undefined;
  let base: string | undefined;
  let flowsBin: string | undefined;
  const paths: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--source") source = rest[++i] ?? "";
    else if (a === "--shipped") shipped = rest[++i];
    else if (a === "--json") json = true;
    else if (a === "--checkout") checkout = rest[++i];
    else if (a === "--base") base = rest[++i];
    else if (a === "--flows-bin") flowsBin = rest[++i];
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
  if (
    source !== "lite" &&
    (checkout !== undefined || base !== undefined || flowsBin !== undefined)
  ) {
    io.err("--checkout, --base and --flows-bin are for --source lite");
    return 2;
  }
  if (paths.length === 0 || [checkout, base, flowsBin].some((v) => v === "")) {
    io.err(USAGE);
    return 2;
  }
  let catalog: ActionCatalog = desktopCatalog;
  if (source === "lite") {
    try {
      catalog = liteCatalog(
        checkout !== undefined ? readLiteContract(resolve(io.cwd, checkout)) : pinnedContract,
      );
    } catch (e) {
      io.err(e instanceof Error ? e.message : String(e));
      return 2;
    }
  }
  const exec = io.exec ?? defaultExec;
  const files = paths.flatMap((p) => definitionFiles(resolve(io.cwd, p)));
  const loaded = files.map((f) => load(chosen, f));

  let baseline: Loaded | undefined;
  if (shipped !== undefined) {
    if (loaded.length !== 1) {
      io.err("--shipped compares one definition: give exactly one file");
      return 2;
    }
    baseline = load(chosen, resolve(io.cwd, shipped));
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

  // Lite: a file already published at --base (or origin/main with --checkout) keeps its versions.
  const rev = base ?? (checkout !== undefined ? "origin/main" : undefined);
  const published = (x: Loaded): boolean => {
    if (rev === undefined) return false;
    const r = exec("git", ["show", `${rev}:./${basename(x.file)}`], { cwd: dirname(x.file) });
    return r.status === 0 && r.stdout === x.text;
  };

  const report: FileReport[] = [];
  for (const x of loaded) {
    const ctx: ValidationContext = {
      catalog,
      knownFlows,
      file: x.file,
      ...(engine !== undefined ? { engine } : {}),
    };
    let issues: LocatedIssue[];
    if (source === "lite") {
      const history = published(x)
        ? []
        : baseline
          ? [baseline.doc]
          : earlier(chosen, x, loaded, false).map((y) => y.doc);
      issues = validatePack(x.text, ctx, { history });
    } else {
      const prev = baseline ?? earlier(chosen, x, loaded, true).at(-1);
      issues = validateText(chosen.adapter, x.text, {
        ...ctx,
        ...(prev ? { shipped: prev.text } : {}),
      }).issues;
    }
    const flow = chosen.flowOf(x);
    report.push({
      file: relative(io.cwd, x.file) || basename(x.file),
      ...(flow ? { flow } : {}),
      issues,
    });
  }

  const unmatched: ToolFinding[] =
    checkout !== undefined
      ? runTammaBrain(resolve(io.cwd, checkout), rev as string, flowsBin, loaded, report, exec)
      : [];

  const toolCount = report.reduce((n, r) => n + (r.tammaBrain?.length ?? 0), unmatched.length);
  const errors = report.reduce(
    (n, r) => n + r.issues.filter((i) => i.severity === "error").length,
    toolCount,
  );
  const off =
    source === "desktop"
      ? [
          ...new Set(
            report
              .filter(
                (r) =>
                  r.flow &&
                  r.issues.some((i) => i.severity === "error" && LOAD_FAILURES.has(i.code)),
              )
              .map((r) => r.flow as string),
          ),
        ].sort()
      : [];
  if (json) {
    io.out(
      JSON.stringify(
        {
          errors,
          off,
          files: report,
          ...(checkout !== undefined ? { tammaBrain: unmatched } : {}),
        },
        null,
        2,
      ),
    );
  } else {
    for (const r of report) {
      if (r.issues.length === 0 && !r.tammaBrain?.length) io.out(`ok  ${r.file}`);
      for (const i of r.issues) {
        io.out(`${r.file}:${i.line ?? 1}:${i.column ?? 1}: ${i.severity} [${i.code}] ${i.message}`);
      }
      for (const f of r.tammaBrain ?? []) {
        const wf = f.workflow ? ` (workflow ${f.workflow})` : "";
        io.out(`${r.file}: error [tamma-brain-flows ${f.check}: ${f.code}] ${f.message}${wf}`);
      }
    }
    for (const f of unmatched) {
      if (f.code === "did-not-run")
        io.out(`error: tamma-brain-flows ${f.check} did not run: ${f.message}`);
      else
        io.out(
          `${f.pack ?? "tamma-brain"}: error [tamma-brain-flows ${f.check}: ${f.code}] ${f.message}`,
        );
    }
    for (const id of off) io.out(`flow ${id} would be turned off: a version fails to load`);
    io.out(`${files.length} definition(s), ${errors} error(s)`);
  }
  return errors > 0 ? 1 : 0;
}

/**
 * Runs tamma-brain's own checks in its checkout and puts each finding next to the file it is
 * about (validate: by the path given; versions: by pack_id@version). Returns the findings that
 * name no file given, and any check that did not run.
 */
function runTammaBrain(
  root: string,
  rev: string,
  flowsBin: string | undefined,
  loaded: Loaded[],
  report: FileReport[],
  exec: NonNullable<CliIO["exec"]>,
): ToolFinding[] {
  const unmatched: ToolFinding[] = [];
  const tool = (args: string[]) =>
    flowsBin !== undefined
      ? exec(flowsBin, args, { cwd: root })
      : exec("cargo", ["run", "-q", "-p", "tamma-brain-flows", "--", ...args], { cwd: root });
  const attach = (i: number, f: ToolFinding) => {
    const r = report[i] as FileReport;
    r.tammaBrain = [...(r.tammaBrain ?? []), f];
  };
  const parsed = (check: ToolFinding["check"], r: ExecResult): unknown[] | null => {
    try {
      const v = JSON.parse(r.stdout) as unknown;
      if (Array.isArray(v)) return v;
    } catch {
      // reported below
    }
    const why =
      r.error?.message ??
      (r.stderr.trim().split(/\r?\n/).slice(-5).join(" | ") || `exit ${r.status}`);
    unmatched.push({ check, code: "did-not-run", message: why });
    return null;
  };

  const files = loaded.map((x) => x.file);
  const validated = parsed("validate", tool(["validate", "--json", ...files]));
  for (const entry of validated ?? []) {
    const e = entry as {
      origin?: string;
      issues?: { code?: string; message?: string; pointer?: string }[];
    };
    const i = files.indexOf(e.origin ?? "");
    for (const issue of e.issues ?? []) {
      const f: ToolFinding = {
        check: "validate",
        code: issue.code ?? "",
        message: issue.message ?? "",
        ...(issue.pointer ? { pointer: issue.pointer } : {}),
      };
      if (i >= 0) attach(i, f);
      else unmatched.push({ ...f, pack: e.origin ?? "" });
    }
  }
  const versions = parsed("versions", tool(["versions", "--base", rev, "--json"]));
  for (const entry of versions ?? []) {
    const e = entry as { code?: string; pack?: string; workflow?: string; message?: string };
    const i = loaded.findIndex((x) => `${x.id}@${x.version}` === e.pack);
    const f: ToolFinding = {
      check: "versions",
      code: e.code ?? "",
      ...(e.workflow ? { workflow: e.workflow } : {}),
      message: e.message ?? "",
    };
    if (i >= 0) attach(i, f);
    else unmatched.push({ ...f, pack: e.pack ?? "" });
  }
  return unmatched;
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
