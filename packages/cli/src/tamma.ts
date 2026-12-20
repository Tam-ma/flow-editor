import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { type Exec, type ExecResult, whyFailed } from "./exec.ts";

/** A finding of tamma-brain's own checks, as the report shows it. */
export interface ToolFinding {
  check: "validate" | "versions" | "release";
  code: string;
  message: string;
  pack?: string;
  workflow?: string;
  pointer?: string;
}

interface PackReport {
  origin: string;
  issues: { code: string; message: string; pointer?: string }[];
}
interface VersionReport {
  code: string;
  pack: string;
  message: string;
  workflow?: string;
}

const text = (v: unknown): v is string => typeof v === "string";
const maybe = (v: unknown) => v === undefined || v === null || text(v);
const obj = (v: unknown) =>
  (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;

const isPackReport = (v: unknown): v is PackReport => {
  const { origin, issues } = obj(v);
  return (
    text(origin) &&
    Array.isArray(issues) &&
    issues.every((i) => text(obj(i).code) && text(obj(i).message) && maybe(obj(i).pointer))
  );
};
const isVersionReport = (v: unknown): v is VersionReport => {
  const o = obj(v);
  return text(o.code) && text(o.pack) && text(o.message) && maybe(o.workflow);
};

/**
 * The report of a run, or why it does not count as one. tamma-brain-flows exits 0 when all is
 * well and 1 when it has findings. Any other exit code, an exit code the report does not bear
 * out, and a report of another shape mean the check did not do its work.
 */
function reportOf<T>(
  r: ExecResult,
  isEntry: (v: unknown) => v is T,
  findings: (entries: T[]) => number,
): { entries: T[] } | { why: string } {
  if (r.error || (r.status !== 0 && r.status !== 1)) return { why: whyFailed(r) };
  let entries: unknown;
  try {
    entries = JSON.parse(r.stdout);
  } catch {
    return { why: r.stderr.trim() ? whyFailed(r) : "it printed no JSON report" };
  }
  if (!Array.isArray(entries) || !entries.every(isEntry)) {
    return { why: "its report is not one this editor can read" };
  }
  if (r.status === 1 && findings(entries) === 0) {
    return { why: `exit code 1 without a finding${r.stderr.trim() ? `: ${whyFailed(r)}` : ""}` };
  }
  return { entries };
}

/** A path as the file system knows it, so two names of one file are equal. */
function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/**
 * Runs tamma-brain's own checks in its checkout `root` and puts each finding on the file it is
 * about. `validate` runs over the whole checkout, because only then does it check the
 * bundles and that each is a source pack; files outside the checkout's packs are checked by name
 * as well. `release --check`, whether the release manifest (at `manifest`) is this build's, runs
 * when there is one to check: a checkout from before `requires` has neither.
 *
 * With `packs`, they are in a flows folder: both checks are of that folder, and `root` only gives
 * the tool. Its report must have `all` the packs of the folder, for all were given to it. `first` says that the base has no packs there, which the tool refuses otherwise.
 *
 * Returns each file's findings, then those about no file given, with any check that did not run.
 */
export function runTammaBrain(
  exec: Exec,
  root: string,
  rev: string,
  flowsBin: string | undefined,
  files: readonly { file: string; tag: string }[],
  manifest: string | undefined,
  packs?: { folder: string; all: readonly string[]; first: boolean },
): { byFile: ToolFinding[][]; other: ToolFinding[] } {
  const byFile: ToolFinding[][] = files.map(() => []);
  const other: ToolFinding[] = [];
  const tool = (args: string[]) =>
    flowsBin !== undefined
      ? exec(flowsBin, args, { cwd: root })
      : exec("cargo", ["run", "-q", "-p", "tamma-brain-flows", "--", ...args], { cwd: root });
  const failed = (check: ToolFinding["check"], why: string) =>
    other.push({ check, code: "did-not-run", message: why });
  /** Why a wrong call was one: tamma-brain no longer has packs of its own to check. */
  const called = (r: ExecResult): ExecResult =>
    !packs && r.status === 2 && r.stderr.includes("--packs")
      ? {
          ...r,
          stderr:
            "this tamma-brain checks only the packs of a flows checkout: name its folder with --flows",
        }
      : r;

  const paths = files.map((f) => real(f.file));
  const left = new Map((packs?.all ?? files.map((f) => f.file)).map((f) => [real(f), f]));
  const where = packs ? ["--packs", packs.folder] : [];
  /** Reads one validate run; `names` are the files it was asked about (none: all there are). */
  const validate = (names: readonly string[]): boolean => {
    const r = reportOf(
      called(tool(["validate", ...where, "--json", ...names])),
      isPackReport,
      (es) => es.reduce((n, e) => n + e.issues.length, 0),
    );
    if ("why" in r) {
      failed("validate", r.why);
      return false;
    }
    const origins = new Set(r.entries.map((e) => e.origin));
    const missing = names.filter((n) => !origins.has(n));
    if (r.entries.length === 0 || missing.length) {
      failed("validate", `its report leaves out ${missing.join(", ") || "every pack"}`);
      return false;
    }
    for (const e of r.entries) {
      const path = real(resolve(packs?.folder ?? root, e.origin));
      const at = paths.flatMap((p, i) => (p === path ? [i] : []));
      left.delete(path);
      for (const issue of e.issues) {
        const f: ToolFinding = {
          check: "validate",
          code: issue.code,
          message: issue.message,
          ...(issue.pointer ? { pointer: issue.pointer } : {}),
        };
        if (at.length) for (const i of at) byFile[i]?.push(f);
        else other.push({ ...f, pack: e.origin });
      }
    }
    return true;
  };
  if (validate([]) && left.size) {
    const rest = [...left.values()];
    if (packs) failed("validate", `its report leaves out ${rest.join(", ")}`);
    else validate(rest);
  }

  const versions = reportOf(
    called(
      tool(["versions", ...where, "--base", rev, ...(packs?.first ? ["--first"] : []), "--json"]),
    ),
    isVersionReport,
    (es) => es.length,
  );
  if ("why" in versions) failed("versions", versions.why);
  else {
    for (const e of versions.entries) {
      const f: ToolFinding = {
        check: "versions",
        code: e.code,
        ...(e.workflow ? { workflow: e.workflow } : {}),
        message: e.message,
      };
      const i = files.findIndex((x) => x.tag === e.pack);
      if (i >= 0) byFile[i]?.push(f);
      else other.push({ ...f, pack: e.pack });
    }
  }

  if (manifest !== undefined) {
    // It has no JSON report: one line says yes, and exit code 1 comes with the reason.
    const r = tool(["release", "--check"]);
    const why = r.stderr.trim();
    if (r.error || (r.status !== 0 && r.status !== 1) || (r.status === 1 && !why)) {
      failed("release", whyFailed(r));
    } else if (r.status === 1) {
      other.push({ check: "release", code: "release-stale", message: why, pack: manifest });
    } else if (!r.stdout.includes("up to date")) {
      failed("release", "it did not say that the manifest is up to date");
    }
  }
  return { byFile, other };
}
