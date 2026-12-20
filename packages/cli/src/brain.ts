import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type Issue, jsonOf, type LocatedIssue } from "@flow-editor/core";
import {
  type BrainContract,
  brainAdapter,
  brainCatalog,
  type FlowFile,
  flowTag,
  parseBrainVersion,
  pinnedContract,
  publishedHash,
  validateFlows,
} from "@flow-editor/source-brain";
import { readBrainCheckout } from "@flow-editor/source-brain/node";
import { runTammaTests, type TammaReport } from "./dotnet.ts";
import { type Exec, UsageError } from "./exec.ts";
import { publishedFiles } from "./published.ts";
import { said } from "./said.ts";

export interface BrainOptions {
  paths: readonly string[];
  flows: string | undefined;
  checkout: string | undefined;
  base: string | undefined;
  shipped: string | undefined;
  engine: number | undefined;
  json: boolean;
  tammaCheck: boolean;
  dotnet: string | undefined;
}

interface Io {
  out: (line: string) => void;
  cwd: string;
  exec: Exec;
}

const LOCK = "published.lock.json";
/** Files that may be beside flows and are none. */
const NOT_FLOWS = new Set([LOCK, "release-manifest.json", "flows.json"]);
const isFlowFile = (path: string) => {
  const parts = path.split(/[\\/]/);
  const name = parts.at(-1) ?? "";
  return (
    name.endsWith(".json") &&
    !name.endsWith(".schema.json") &&
    !name.includes("catalog") &&
    !NOT_FLOWS.has(name) &&
    !parts.slice(0, -1).some((p) => p.startsWith(".") || p === "node_modules")
  );
};

/** The flow files a path names: itself, or those in the folder. */
function filesIn(path: string, named: string): string[] {
  const stat = statSync(path, { throwIfNoEntry: false });
  if (!stat) throw new UsageError(`${named} is not there`);
  if (!stat.isDirectory()) return [path];
  return readdirSync(path, { recursive: true, encoding: "utf8" })
    .filter(isFlowFile)
    .sort()
    .map((f) => join(path, f));
}

/** The flows folder a file is in by its place, `<folder>/<id>/<version>.json`. */
const folderOf = (file: string): string | undefined =>
  parseBrainVersion(basename(file, ".json")) ? dirname(dirname(file)) : undefined;

function text(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    throw new UsageError(`${file} cannot be read: ${e instanceof Error ? e.message : e}`);
  }
}

/** The lock of a flows folder: in it, or beside it as Tamma has it today. */
function lockOf(folder: string): Record<string, string> | undefined {
  for (const file of [join(folder, LOCK), join(dirname(folder), LOCK)]) {
    if (!statSync(file, { throwIfNoEntry: false })) continue;
    let entries: unknown;
    try {
      entries = jsonOf(text(file));
    } catch (e) {
      throw new UsageError(`${file} cannot be read: ${e instanceof Error ? e.message : e}`);
    }
    const ok =
      entries !== null &&
      typeof entries === "object" &&
      !Array.isArray(entries) &&
      Object.values(entries).every((v) => typeof v === "string");
    if (!ok) throw new UsageError(`${file} must be an object of <id>@<version> to a hash`);
    return entries as Record<string, string>;
  }
  return undefined;
}

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Every flow file of a folder at a revision. One that is not JSON cannot be compared with. */
function publishedAt(exec: Exec, rev: string, folder: string): FlowFile[] {
  return publishedFiles(exec, rev, { cwd: folder, path: ".", deep: true }, isFlowFile).map((f) => {
    if (brainAdapter.parse(f.text).doc === null) {
      throw new UsageError(`--base ${rev}: ${f.path} there is not a Brain flow`);
    }
    return { text: f.text };
  });
}

interface FileReport {
  file: string;
  flow?: string;
  issues: LocatedIssue[];
  tamma?: TammaReport["files"][number];
}

/** `validate --source brain`; returns the exit code. */
export function validateBrain(o: BrainOptions, io: Io, usage: string): number {
  const at = (path: string) => resolve(io.cwd, path);
  if (o.dotnet !== undefined && !o.tammaCheck) {
    throw new UsageError("--dotnet goes with --tamma-check");
  }
  if (o.tammaCheck && o.checkout === undefined) {
    throw new UsageError("--tamma-check runs in a Tamma checkout: give it with --checkout");
  }
  if (o.shipped !== undefined && o.base !== undefined) {
    throw new UsageError("--shipped and --base both say what is published: give one of them");
  }
  if (o.paths.length === 0 && o.flows === undefined) throw new UsageError(usage);

  let contract: BrainContract = pinnedContract;
  if (o.checkout !== undefined) {
    try {
      contract = readBrainCheckout(at(o.checkout));
    } catch (e) {
      throw new UsageError(e instanceof Error ? e.message : String(e));
    }
  }

  const all = o.flows !== undefined ? filesIn(at(o.flows), `--flows ${o.flows}`) : [];
  const files = o.paths.length ? [...new Set(o.paths.flatMap((p) => filesIn(at(p), p)))] : all;
  if (files.length === 0) {
    throw new UsageError(
      `no flow files in ${[...o.paths, o.flows ?? ""].filter(Boolean).join(", ")}`,
    );
  }
  const places = files.map(folderOf);
  const folders =
    o.flows !== undefined
      ? [at(o.flows)]
      : [...new Set(places.filter((p): p is string => p !== undefined))];
  const given = new Set(files);
  const others = (o.flows !== undefined ? all : folders.flatMap((f) => filesIn(f, f)))
    .filter((f) => !given.has(f))
    .map((f) => ({ text: text(f) }));
  const head = files.map((file) => ({ file, text: text(file) }));

  const ctx = {
    catalog: brainCatalog(contract),
    ...(o.engine !== undefined ? { engine: o.engine } : {}),
  };
  const result =
    o.shipped !== undefined
      ? againstShipped(at(o.shipped), o.shipped, head, others, ctx, lockIn(folders))
      : validateFlows(head, ctx, {
          others,
          ...publishedIn(folders, o.base, io.exec),
          // One folder, and every file checked is in it: nothing else of the history can be missing.
          complete: folders.length === 1 && (o.flows !== undefined || !places.includes(undefined)),
        });

  const tags = head.map((h) => flowTag(brainAdapter.parse(h.text).doc));
  const tamma =
    o.tammaCheck && o.checkout !== undefined
      ? runTammaTests(
          io.exec,
          at(o.checkout),
          // Named from where the CLI runs, not from the checkout; a bare name is on the PATH.
          o.dotnet !== undefined && /[\\/]/.test(o.dotnet) && !isAbsolute(o.dotnet)
            ? at(o.dotnet)
            : (o.dotnet ?? "dotnet"),
          files.map((file, i) => ({ file, tag: `${tags[i]?.id}@${tags[i]?.version}` })),
        )
      : undefined;

  const report = files.map((file, i): FileReport => {
    const found = tamma?.files[i] ?? [];
    const flow = tags[i]?.id;
    return {
      file: relative(io.cwd, file) || basename(file),
      ...(flow !== undefined ? { flow } : {}),
      issues: result.files[i] ?? [],
      ...(found.length ? { tamma: found } : {}),
    };
  });
  const isError = (i: Issue) => i.severity === "error";
  const errors =
    report.reduce((n, r) => n + r.issues.filter(isError).length + (r.tamma?.length ?? 0), 0) +
    result.other.filter(isError).length +
    (tamma ? tamma.other.length + (tamma.incomplete.length ? 1 : 0) : 0);

  if (o.json) {
    const { files: _files, ...rest } = tamma ?? { files: [] };
    const ran = tamma ? { ran: tamma.incomplete.length === 0, ...rest } : { ran: false };
    const body = {
      errors,
      contract: contract.origin,
      files: report,
      other: result.other,
      tamma: ran,
    };
    io.out(JSON.stringify(body, null, 2));
    return errors > 0 ? 1 : 0;
  }
  for (const r of report) {
    if (r.issues.length === 0 && !r.tamma) io.out(`ok  ${r.file}`);
    for (const i of r.issues) {
      io.out(
        `${r.file}:${i.line ?? 1}:${i.column ?? 1}: ${i.severity} [${i.code}] ${i.message}${said(i)}`,
      );
    }
    for (const f of r.tamma ?? []) io.out(`${r.file}: error [tamma ${f.test}] ${f.message}`);
  }
  for (const i of result.other) io.out(`${i.severity} [${i.code}] ${i.message}${said(i)}`);
  for (const f of tamma?.other ?? []) io.out(`error [tamma ${f.test}] ${f.message}`);
  if (contract.origin === "stub") {
    io.out(
      "note: checked with the bundled contract, which lists only the shared activities: give --checkout <tamma> for the rest",
    );
  }
  io.out(tammaLine(tamma));
  io.out(`${files.length} definition(s), ${errors} error(s)`);
  return errors > 0 ? 1 : 0;
}

function tammaLine(t: TammaReport | undefined): string {
  if (!t) return "Tamma's own check: not run (--tamma-check runs it)";
  if (t.incomplete.length) {
    return `error: Tamma's own check did not run in full: ${t.incomplete.join("; ")}`;
  }
  return t.failed
    ? `Tamma's own check: ${t.failed} of ${t.tests} test(s) failed`
    : `Tamma's own check: ${t.tests} test(s) passed`;
}

/** The lock of the folders, when one has it. */
function lockIn(folders: readonly string[]) {
  const locks = folders.map(lockOf).filter((l) => l !== undefined);
  return locks.length
    ? { lock: { entries: Object.assign({}, ...locks), hash: publishedHash(sha256) } }
    : {};
}

/** What is published: at the revision named, and by the lock of the folder. */
function publishedIn(folders: readonly string[], base: string | undefined, exec: Exec) {
  if (base !== undefined && folders.length === 0) {
    throw new UsageError("--base needs the flows folder: give it with --flows");
  }
  return {
    ...(base !== undefined
      ? { published: folders.flatMap((f) => publishedAt(exec, base, f)) }
      : {}),
    ...lockIn(folders),
  };
}

/** One file against the one published version named, and the lock of its folder if it has one. */
function againstShipped(
  path: string,
  named: string,
  head: readonly FlowFile[],
  others: readonly FlowFile[],
  ctx: Parameters<typeof validateFlows>[1],
  lock: ReturnType<typeof lockIn>,
): ReturnType<typeof validateFlows> {
  if (head.length !== 1) {
    throw new UsageError("--shipped compares one definition: give exactly one file");
  }
  const tagOf = (t: string) => flowTag(brainAdapter.parse(t).doc);
  const shipped = { text: text(path) };
  const was = tagOf(shipped.text).id;
  if (was === undefined) {
    throw new UsageError(`--shipped ${named} is not a flow definition that can be read`);
  }
  const id = tagOf(head[0]!.text).id;
  if (was !== id)
    throw new UsageError(`--shipped ${named} is another flow (${was}, not ${id ?? "?"})`);
  const knownFlows = new Map<string, string[]>();
  for (const x of others) {
    const t = tagOf(x.text);
    if (t.id === undefined || t.version === undefined) continue;
    knownFlows.set(t.id, [...(knownFlows.get(t.id) ?? []), t.version]);
  }
  return validateFlows(head, { ...ctx, knownFlows }, { published: [shipped], ...lock });
}
