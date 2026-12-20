import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import {
  type LocatedIssue,
  type SourceAdapter,
  type ValidationContext,
  validateText,
} from "@flow-editor/core";
import { desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";

export interface CliIO {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: string;
}

const USAGE = `usage: flow-editor validate [--source desktop] [--shipped <file>] [--json] <file|folder>...

Checks flow definitions: schema, actions, reachability, outcomes, code floors, version and engine
rules. A folder is searched for *.json definitions (schema files are skipped). Exit code 1 when
any definition has an error.`;

const SOURCES: Record<string, { adapter: SourceAdapter<unknown>; ctx: ValidationContext }> = {
  desktop: { adapter: desktopAdapter as SourceAdapter<unknown>, ctx: { catalog: desktopCatalog } },
};

function definitionFiles(path: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  return readdirSync(path, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".json") && !f.endsWith(".schema.json"))
    .sort()
    .map((f) => join(path, f));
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
  const paths: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--source") source = rest[++i] ?? "";
    else if (a === "--shipped") shipped = rest[++i];
    else if (a === "--json") json = true;
    else if (a.startsWith("--")) {
      io.err(`unknown option ${a}\n${USAGE}`);
      return 2;
    } else paths.push(a);
  }
  const chosen = SOURCES[source];
  if (!chosen || paths.length === 0) {
    io.err(chosen ? USAGE : `unknown source ${source} (known: ${Object.keys(SOURCES).join(", ")})`);
    return 2;
  }
  const resolve = (p: string) =>
    p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p) ? p : join(io.cwd, p);
  const shippedText = shipped === undefined ? undefined : readFileSync(resolve(shipped), "utf8");
  const files = paths.flatMap((p) => definitionFiles(resolve(p)));
  const report: { file: string; issues: LocatedIssue[] }[] = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const ctx = shippedText === undefined ? chosen.ctx : { ...chosen.ctx, shipped: shippedText };
    report.push({
      file: relative(io.cwd, file) || file,
      issues: validateText(chosen.adapter, text, ctx).issues,
    });
  }
  const errors = report.reduce(
    (n, r) => n + r.issues.filter((i) => i.severity === "error").length,
    0,
  );
  if (json) io.out(JSON.stringify({ errors, files: report }, null, 2));
  else {
    for (const r of report) {
      if (r.issues.length === 0) io.out(`ok  ${r.file}`);
      for (const i of r.issues) {
        io.out(`${r.file}:${i.line ?? 1}:${i.column ?? 1}: ${i.severity} [${i.code}] ${i.message}`);
      }
    }
    io.out(`${files.length} definition(s), ${errors} error(s)`);
  }
  return errors > 0 ? 1 : 0;
}
