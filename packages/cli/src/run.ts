import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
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
import {
  DESKTOP_CONTRACT_FILES,
  desktopAdapter,
  desktopCatalog,
  pathParts,
} from "@flow-editor/source-desktop";
import { readDesktopContract } from "@flow-editor/source-desktop/node";
import {
  LITE_PACKS_PATH,
  LITE_RELEASES_PATH,
  type LiteRelease,
  liteAdapter,
  liteCatalog,
  liteInfo,
  packTag,
  parseLiteRelease,
  pinnedContract,
  type ReleaseProblem,
  validatePacks,
} from "@flow-editor/source-lite";
import { readLiteContract } from "@flow-editor/source-lite/node";
import { validateBrain } from "./brain.ts";
import { defaultExec, type Exec, UsageError } from "./exec.ts";
import { type PackFolder, packFolderOf, readPacks, refuseMoved } from "./packs.ts";
import { type Place, placeOf, publishedFiles } from "./published.ts";
import { said } from "./said.ts";
import { runTammaBrain, type ToolFinding } from "./tamma.ts";

export type { ExecResult } from "./exec.ts";

export interface CliIO {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: string;
  /** Runs a program with arguments (never through a shell); tests give a fake one. */
  exec?: Exec;
}

const USAGE = `usage: flow-editor validate [--source desktop] [--checkout <tamma-desktop>] [--engine N]
                          [--shipped <file>] [--json] <file|folder>...
       flow-editor validate --source lite [--checkout <tamma-brain> [--flows-bin <path>]]
                          [--base <rev>] [--flows <folder>] [--engine N] [--shipped <file>] [--json]
                          [<file|folder>...]
       flow-editor validate --source brain [--checkout <tamma>] [--flows <folder>] [--base <rev>]
                          [--tamma-check [--dotnet <path>]] [--engine N] [--shipped <file>] [--json]
                          [<file|folder>...]

Checks flow definitions: schema, actions, reachability, outcomes, code floors, version and engine
rules. A folder is searched for *.json definitions (schema and catalog files are skipped).

Versions: a Desktop definition is checked against the highest earlier version among the files
given in the same folder (<id>/<version>.json). --shipped <file> gives the baseline instead, for
one flow (it must name the same flow id). Sub-flow calls are checked against the definitions
given. --engine N checks against engine N instead of the one the source runs today. A Desktop
flow with any version that fails would be turned off by the runtime, and the report says so.

Desktop (--source desktop, or none): a file found in a folder, or named as a version, has to be
<id>/<version>.json for the id and the version it says.
  --checkout <dir>   a tamma-desktop checkout: read the flow schemas and the action catalog from it.
                     Without it the editor's bundled copies are used, and the report says so: they
                     are not what any one Desktop has. \`tamma flow check\` is not run.

Lite (--source lite): a file is a pack; each of its workflows is a flow, <pack_id>/<workflow_id>.
The files given are checked together: no version in two files, no workflow version with two
contents, and each version against the earlier ones of its pack.
  --base <rev>       what git revision <rev> holds is published. A published version must be
                     unchanged, and is not held to the version rules again; any other is new, and
                     must be newer than every published one. Every pack next to the files given
                     counts (all of packs/ in tamma-brain's layout), also those not given.
  --flows <folder>   the folder of Lite packs in a flows checkout, <folder>/<pack_id>/<version>.json.
                     Every pack in it counts in the checks; without a file named, all of them are
                     checked. Left out, a file in a flows checkout is found by its flows.json.
                     <rev> is then a revision of the flows repository, the published packs are the
                     folder's, and tamma-brain's checks are of that folder (--packs), not of its
                     own checkout. A <rev> whose flows.json has the packs in another folder is
                     refused: they would lose their history.
  --checkout <dir>   a tamma-brain checkout: read the Lite schema, catalog and release
                     manifests from it, take its packs at <rev> as the published ones, and also
                     run its own checks over all of it, \`tamma-brain-flows validate\`,
                     \`versions --base <rev>\` and \`release --check\` (cargo run
                     -p tamma-brain-flows, or --flows-bin), next to the editor's.
                     <rev> is --base, or origin/main.

Brain (--source brain): a file is one version of a flow, <flows folder>/<id>/<version>.json. The flows
folder and the product checkout are separate, and may be in different repositories.
  --flows <folder>   the flows folder. Every version in it is known to the checks; without a file
                     named, all of them are checked. Left out, it is the folder the files are in.
  --checkout <dir>   a Tamma checkout: read the flow schema and the activity catalog from it.
                     Without it the bundled copies are used, which list only the shared activities.
  --base <rev>       what git revision <rev> holds in the flows folder is published (origin/main,
                     in the flows repository): still there, unchanged, and older than every
                     new version.
  --shipped <file>   gives the one published version to compare one file with. Not with --base.
  --tamma-check      also run Tamma's own tests of flow files on the flows folder (they build in the
                     checkout, with the .NET 8 SDK; --dotnet <path> names another dotnet). A run that
                     did not check every file is an error.

Exit code 1 when any definition has an error, 2 on a wrong call.`;

const SKIP = /(\.schema\.json|catalog[^/\\]*\.json)$/;
/** Desktop's contract files, where they are: beside its folders of flows, never in one. */
const DESKTOP_CONTRACT: ReadonlySet<string> = new Set(Object.values(DESKTOP_CONTRACT_FILES));

function definitionFiles(path: string, source: string): string[] {
  if (!statSync(path).isDirectory()) return [path];
  const skip = (f: string) => (source === "desktop" ? DESKTOP_CONTRACT.has(f) : SKIP.test(f));
  return readdirSync(path, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".json") && !skip(f))
    .sort()
    .map((f) => join(path, f));
}

interface Loaded {
  file: string;
  text: string;
  doc: unknown;
  id?: string;
  version?: string;
  /** The path it is checked at, when that is not its own. */
  place?: string;
}

interface Source {
  adapter: SourceAdapter<unknown>;
  /** The id and version a document declares. */
  identify(doc: unknown): { id?: string; version?: string };
  flowOf(x: Loaded): string | undefined;
}

/**
 * Where a Desktop definition has to be, `<id>/<version>.json` in a folder of flows, as the path its
 * check looks at. A file given on its own under another name, such as an export, has no such place.
 */
function desktopPlace(file: string, walked: boolean): string {
  const [id, name] = [basename(dirname(file)), basename(file)];
  // Named like a version, whether or not its numbers fit: Desktop's check reads the name as one.
  const held = walked || /^\d+\.\d+\.\d+\.json$/.test(name);
  return held && id ? `flows/${id}/${name}` : file;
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
    // The flow a file belongs to: its folder's id in Desktop's layout, else the id it declares.
    flowOf: (x) => pathParts(x.place ?? x.file)?.id ?? x.id,
  },
  lite: {
    adapter: liteAdapter(0) as SourceAdapter<unknown>,
    identify: packTag,
    flowOf: (x) => x.id,
  },
};

function load(source: Source, file: string): Loaded {
  const text = readFileSync(file, "utf8");
  const doc = source.adapter.parse(text).doc;
  return { file, text, doc, ...source.identify(doc) };
}

/** The highest version below `x` among the files in `x`'s own folder that define the same flow. */
function previousVersion(x: Loaded, all: readonly Loaded[]): Loaded | undefined {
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

interface FileReport {
  file: string;
  flow?: string;
  issues: LocatedIssue[];
  tammaBrain?: ToolFinding[];
}

/** Runs the CLI; returns the exit code. */
export function run(argv: string[], io: CliIO): number {
  try {
    return validate(argv, io);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    io.err(e.message);
    return 2;
  }
}

function validate(argv: string[], io: CliIO): number {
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
  let flows: string | undefined;
  let dotnet: string | undefined;
  let tammaCheck = false;
  const paths: string[] = [];
  /** The value after option `i`: never another option, and never missing. */
  const flagValue = (i: number): string => {
    const v = rest[i + 1];
    if (v === undefined || v === "" || v.startsWith("--")) {
      throw new UsageError(`${rest[i]} needs a value\n${USAGE}`);
    }
    return v;
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--source") source = flagValue(i++);
    else if (a === "--shipped") shipped = flagValue(i++);
    else if (a === "--json") json = true;
    else if (a === "--checkout") checkout = flagValue(i++);
    else if (a === "--base") base = flagValue(i++);
    else if (a === "--flows-bin") flowsBin = flagValue(i++);
    else if (a === "--flows") flows = flagValue(i++);
    else if (a === "--dotnet") dotnet = flagValue(i++);
    else if (a === "--tamma-check") tammaCheck = true;
    else if (a === "--engine") {
      const raw = flagValue(i++);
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
  if (source === "brain") {
    if (flowsBin !== undefined) throw new UsageError("--flows-bin is for --source lite");
    return validateBrain(
      { paths, flows, checkout, base, shipped, engine, json, tammaCheck, dotnet },
      { ...io, exec: io.exec ?? defaultExec },
      USAGE,
    );
  }
  if (dotnet !== undefined || tammaCheck) {
    throw new UsageError("--tamma-check and --dotnet are for --source brain");
  }
  if (flows !== undefined && source !== "lite") {
    throw new UsageError("--flows is for --source lite and --source brain");
  }
  let chosen = SOURCES[source];
  if (!chosen) {
    io.err(`unknown source ${source} (known: ${Object.keys(SOURCES).join(", ")}, brain)`);
    return 2;
  }
  if (source !== "lite" && (base !== undefined || flowsBin !== undefined)) {
    throw new UsageError("--base and --flows-bin are for --source lite");
  }
  if (flowsBin !== undefined && checkout === undefined) {
    io.err("--flows-bin goes with --checkout");
    return 2;
  }
  if (paths.length === 0 && flows === undefined) {
    io.err(USAGE);
    return 2;
  }
  const exec = io.exec ?? defaultExec;
  /** What a Desktop definition is checked against, when that is not all the checkout's own. */
  let contractNote: string | undefined;
  let catalog: ActionCatalog = desktopCatalog;
  if (source === "desktop" && checkout !== undefined) {
    const contract = desktopOf(resolve(io.cwd, checkout));
    chosen = { ...chosen, adapter: contract.adapter as SourceAdapter<unknown> };
    catalog = contract.catalog;
    const own = (which: (o: (typeof contract.ownCopies)[number]) => unknown) =>
      contract.ownCopies.filter(which).map((o) => o.file);
    const said = [
      own((o) => o.missing).length
        ? `Not in this checkout: ${own((o) => o.missing).join(" and ")}.`
        : "",
      own((o) => o.unusable).length
        ? `Not usable in this checkout: ${own((o) => o.unusable).join(" and ")}.`
        : "",
    ].filter(Boolean);
    contractNote = said.length
      ? `${said.join(" ")} The editor's own copies are used in their place.`
      : undefined;
  } else if (source === "desktop") {
    contractNote =
      "Checked against the editor's bundled copies of Desktop's schemas and catalog: give --checkout <tamma-desktop> for what a checkout has.";
  }
  const root = source === "lite" && checkout !== undefined ? resolve(io.cwd, checkout) : undefined;
  const rev = base ?? (root !== undefined ? "origin/main" : undefined);
  const named = paths.map((p) => resolve(io.cwd, p));
  let packs: PackFolder | undefined;
  if (source === "lite") {
    const folder =
      flows !== undefined ? resolve(io.cwd, flows) : named.map(packFolderOf).find((f) => f);
    if (folder !== undefined) packs = readPacks(folder, named);
  }
  let releaseProblems: ReleaseProblem[] = [];
  if (source === "lite") {
    let contract = pinnedContract;
    if (root !== undefined && rev !== undefined) {
      try {
        contract = readLiteContract(root);
      } catch (e) {
        io.err(e instanceof Error ? e.message : String(e));
        return 2;
      }
      releaseProblems = contract.releaseProblems ?? [];
      // A manifest in the working tree may have been changed: the published ones count. <rev> is
      // the flows repository's when the packs are there; the tool has this tree's built in.
      if (!packs) contract = { ...contract, releases: publishedReleases(exec, rev, root) };
    }
    catalog = liteCatalog(contract);
  }
  const { adapter } = chosen;
  const from = chosen;
  const files = packs
    ? packs.files.map((f) => f.path)
    : named.flatMap((p) => definitionFiles(p, source));
  const given = new Set(named);
  const loaded = files.map((f): Loaded => {
    const x = load(from, f);
    return source === "desktop" ? { ...x, place: desktopPlace(f, !given.has(f)) } : x;
  });
  const others = (packs?.others ?? []).map((f) => load(from, f.path));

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
  for (const x of [...loaded, ...others]) {
    if (x.id && x.version) knownFlows.set(x.id, [...(knownFlows.get(x.id) ?? []), x.version]);
  }

  const ctx: ValidationContext = {
    catalog,
    knownFlows,
    ...(engine !== undefined ? { engine } : {}),
  };
  let issues: LocatedIssue[][];
  let first = false;
  if (source === "lite") {
    const published =
      rev === undefined
        ? undefined
        : publishedPacks(exec, rev, root, loaded, adapter, packs?.folder);
    first = packs !== undefined && published?.length === 0;
    if (packs && rev !== undefined) refuseMoved(exec, rev, packs, first);
    // Only a pack in a flows folder is held to its place. The others' issues are left out below.
    const places = packs && [...packs.files, ...packs.others];
    issues = validatePacks(
      [...loaded, ...others].map(({ text }, i) => ({
        text,
        ...(places ? { file: places[i]!.file } : {}),
      })),
      ctx,
      published || baseline
        ? { base: [...(baseline ? [baseline.doc] : []), ...(published ?? [])] }
        : {},
    );
  } else {
    issues = loaded.map((x) => {
      const prev = baseline ?? previousVersion(x, loaded);
      return validateText(adapter, x.text, {
        ...ctx,
        file: x.place ?? x.file,
        ...(prev ? { shipped: prev.text } : {}),
        ...(!baseline && prev ? { measuredFrom: "previous" as const } : {}),
      }).issues;
    });
  }
  const tools =
    root !== undefined && rev !== undefined
      ? runTammaBrain(
          exec,
          root,
          rev,
          // Named from where the CLI runs, not from the checkout; a bare name is on the PATH.
          flowsBin !== undefined && /[\\/]/.test(flowsBin) && !isAbsolute(flowsBin)
            ? resolve(io.cwd, flowsBin)
            : flowsBin,
          loaded.map((x) => ({ file: x.file, tag: `${x.id}@${x.version}` })),
          !packs && liteInfo(catalog).declaresEngine
            ? `${LITE_RELEASES_PATH}/${liteInfo(catalog).contract.build?.gateway ?? "?"}.json`
            : undefined,
          packs && {
            folder: packs.folder,
            all: [...packs.files, ...packs.others].map((f) => f.path),
            first,
          },
        )
      : undefined;
  const unmatched = tools?.other ?? [];
  const report = loaded.map((x, i): FileReport => {
    const flow = from.flowOf(x);
    const found = tools?.byFile[i] ?? [];
    return {
      file: relative(io.cwd, x.file) || basename(x.file),
      ...(flow ? { flow } : {}),
      issues: issues[i] ?? [],
      ...(found.length ? { tammaBrain: found } : {}),
    };
  });

  const misplaced = packs?.problems ?? [];
  const toolCount = report.reduce(
    (n, r) => n + (r.tammaBrain?.length ?? 0),
    unmatched.length + releaseProblems.length + misplaced.length,
  );
  const errors = report.reduce(
    (n, r) => n + r.issues.filter((i) => i.severity === "error").length,
    toolCount,
  );
  const fails = (i: LocatedIssue, version = "") =>
    i.severity === "error" &&
    (LOAD_FAILURES.has(i.code) || (i.code === "version-bump" && !parseVersion(version)));
  const off =
    source === "desktop"
      ? [
          ...new Set(
            report.flatMap(({ flow, issues }, n) =>
              flow && issues.some((i) => fails(i, loaded[n]?.version)) ? [flow] : [],
            ),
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
          ...(packs ? { folder: misplaced } : {}),
          ...(contractNote ? { contract: contractNote } : {}),
          ...(root !== undefined ? { tammaBrain: unmatched, releases: releaseProblems } : {}),
        },
        null,
        2,
      ),
    );
  } else {
    for (const r of report) {
      if (r.issues.length === 0 && !r.tammaBrain?.length) io.out(`ok  ${r.file}`);
      for (const i of r.issues) {
        io.out(
          `${r.file}:${i.line ?? 1}:${i.column ?? 1}: ${i.severity} [${i.code}] ${i.message}${said(i)}`,
        );
      }
      for (const f of r.tammaBrain ?? []) {
        const wf = f.workflow ? ` (workflow ${f.workflow})` : "";
        io.out(`${r.file}: error [tamma-brain-flows ${f.check}: ${f.code}] ${f.message}${wf}`);
      }
    }
    for (const p of misplaced) io.out(`${p.file}: error [path-mismatch] ${p.message}`);
    for (const p of releaseProblems) io.out(`${p.file}: error [release] ${p.message}`);
    for (const f of unmatched) {
      if (f.code === "did-not-run")
        io.out(`error: tamma-brain-flows ${f.check} did not run: ${f.message}`);
      else
        io.out(
          `${f.pack ?? "tamma-brain"}: error [tamma-brain-flows ${f.check}: ${f.code}] ${f.message}`,
        );
    }
    for (const id of off) io.out(`flow ${id} would be turned off: a version fails to load`);
    if (contractNote) io.out(contractNote);
    io.out(`${files.length} definition(s), ${errors} error(s)`);
  }
  return errors > 0 ? 1 : 0;
}

function desktopOf(checkout: string) {
  try {
    return readDesktopContract(checkout);
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
}

/**
 * Every pack published at `rev`: the flows folder's, else the checkout's, when there is one, else
 * those next to the files given. A file there that is not JSON cannot be compared with, so it is refused.
 */
function publishedPacks(
  exec: Exec,
  rev: string,
  root: string | undefined,
  loaded: readonly Loaded[],
  adapter: SourceAdapter<unknown>,
  folder: string | undefined,
): unknown[] {
  const places: Place[] = folder
    ? [{ cwd: folder, path: ".", deep: true }]
    : root !== undefined
      ? [{ cwd: root, path: LITE_PACKS_PATH, deep: true }]
      : [...new Map(loaded.map((x) => [placeOf(x.file).cwd, placeOf(x.file)])).values()];
  return places.flatMap((place) =>
    publishedFiles(exec, rev, place, (f) => folder !== undefined || !SKIP.test(f)).map((f) => {
      const { doc } = adapter.parse(f.text);
      if (doc === null) throw new UsageError(`--base ${rev}: ${f.path} there is not a pack`);
      return doc;
    }),
  );
}

/** The release manifests at `rev`, which never change. One that cannot be read is refused. */
function publishedReleases(exec: Exec, rev: string, root: string): LiteRelease[] {
  const place = { cwd: root, path: LITE_RELEASES_PATH, deep: true };
  return publishedFiles(exec, rev, place, () => true).map((f) => {
    try {
      return parseLiteRelease(f.path, f.text);
    } catch (e) {
      throw new UsageError(`--base ${rev}: ${e instanceof Error ? e.message : e}`);
    }
  });
}

/**
 * Issues the runtime loader refuses a definition for (which turn the whole flow off). Others, such
 * as a version bump that is too small or a range no version is in, need the files around it, which
 * the loader does not look at. A version it cannot read at all is one too (see `fails`).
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
  "loosened-floor",
  "engine-too-low",
  "missing-outcome",
  "unknown-param",
  "unknown-trigger",
  "requires-flows",
  "built-in-id",
]);
