// Lite packs in a flows checkout: which folder they are in, and which of them are asked about.
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { flowsLayout } from "@flow-editor/core";
import { liteAdapter, packTag } from "@flow-editor/source-lite";
import { type PackPlace, readPackFolder } from "@flow-editor/source-lite/node";
import { type Exec, UsageError, whyFailed } from "./exec.ts";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const FLOWS_JSON = "flows.json";

/** The flows checkout a path is in: its root, and its folder for Lite, if it names one. */
interface Checkout {
  root: string;
  /** From the root, with `/`. */
  lite: string | undefined;
}

/**
 * The flows checkout `path` is in, read as the app reads it; none for a path that is in none.
 * Looks no further up than the repository.
 */
function checkoutOf(path: string): Checkout | undefined {
  for (let root = path; ; root = dirname(root)) {
    const file = join(root, FLOWS_JSON);
    if (existsSync(file)) {
      try {
        if (lstatSync(file).isSymbolicLink()) throw new Error("its flows.json is a link");
        return { root, lite: flowsLayout(readFileSync(file, "utf8")).get("lite") };
      } catch (e) {
        throw new UsageError(`${root} cannot be used as a flows checkout: ${message(e)}`);
      }
    }
    if (existsSync(join(root, ".git")) || dirname(root) === root) return undefined;
  }
}

/** The folder of Lite packs of the flows checkout `path` is in; none when it is in none. */
export function packFolderOf(path: string): string | undefined {
  const checkout = checkoutOf(path);
  if (!checkout) return undefined;
  if (checkout.lite === undefined) {
    throw new UsageError(
      `${join(checkout.root, FLOWS_JSON)} names no folder for lite: give it with --flows`,
    );
  }
  return join(checkout.root, ...checkout.lite.split("/"));
}

export interface PackFolder {
  folder: string;
  /** The root of the flows checkout it is in, when that has a `flows.json`. */
  root: string | undefined;
  /** The packs asked about: those at the paths given, or all. */
  files: PackPlace[];
  /** The rest of the folder: what was asked about is checked together with them. */
  others: PackPlace[];
  /** What is in the folder and should not be. */
  problems: { file: string; message: string }[];
}

/** Reads the folder. Each of `paths` is the folder, or a pack or a pack's folder in it. */
export function readPacks(folder: string, paths: readonly string[]): PackFolder {
  for (const p of paths) {
    const from = relative(folder, p);
    if (from === ".." || from.startsWith(`..${sep}`) || join(folder, from) !== p) {
      throw new UsageError(`${p} is not in ${folder}, the folder of Lite packs`);
    }
  }
  const root = checkoutOf(folder)?.root;
  let all: ReturnType<typeof readPackFolder>;
  try {
    // git knows the packs by their real path only, so it would say that none is published.
    if (
      root !== undefined &&
      realpathSync.native(folder) !== join(realpathSync.native(root), relative(root, folder))
    ) {
      throw new Error("it is a link, is below one, or has another name on the disk");
    }
    all = readPackFolder(folder);
  } catch (e) {
    throw new UsageError(`no Lite packs can be read from ${folder}: ${message(e)}`);
  }
  const at = (p: string) => (f: PackPlace) =>
    p === folder || f.path === p || f.path.startsWith(`${p}${sep}`);
  const none = (paths.length ? paths : [folder]).filter((p) => !all.files.some(at(p)));
  if (none.length) throw new UsageError(`no Lite pack at ${none.join(", ")}`);
  const asked = (f: PackPlace) => paths.length === 0 || paths.some((p) => at(p)(f));
  return {
    folder,
    root,
    files: all.files.filter(asked),
    others: all.files.filter((f) => !asked(f)),
    problems: all.problems,
  };
}

/**
 * Refuses a base that has the packs in another folder: what is here would pass for new, without its
 * history, whatever the packs are called. The `flows.json` at `rev` says which folder that is. When
 * there is none, and nothing is in this folder at `rev` (`first`), any pack there is a history.
 */
export function refuseMoved(exec: Exec, rev: string, packs: PackFolder, first: boolean): void {
  const why = (r: ReturnType<Exec>, what: string) =>
    new UsageError(`--base ${rev}: git ${what}: ${whyFailed(r)}`);
  const git = (cwd: string, ...args: string[]): string => {
    const r = exec("git", args, { cwd });
    if (r.status !== 0) throw why(r, args[0] ?? "");
    return r.stdout;
  };
  const inRepository = (cwd: string) =>
    git(cwd, "rev-parse", "--show-prefix").replace(/\r?\n$/, "");
  const { folder } = packs;
  const commit = git(folder, "rev-parse", "--verify", `${rev}^{commit}`).trim();
  const files = (path: string) =>
    git(folder, "ls-tree", "-r", "-z", "--name-only", "--full-tree", commit, "--", path)
      .split("\0")
      .filter(Boolean);
  const top = packs.root === undefined ? "" : inRepository(packs.root);
  const refuse = (where: string) =>
    new UsageError(
      `--base ${rev} has Lite packs in ${where}, which is not this folder: here they would lose their history`,
    );

  const layout = `${top}${FLOWS_JSON}`;
  if (files(layout).length) {
    let lite: string | undefined;
    try {
      lite = flowsLayout(git(folder, "show", `${commit}:${layout}`)).get("lite");
    } catch (e) {
      throw e instanceof UsageError ? e : new UsageError(`--base ${rev}: ${message(e)}`);
    }
    if (lite !== undefined) {
      const was = `${top}${lite}/`;
      const found = was === inRepository(folder) ? undefined : files(was).find(isJson);
      if (found !== undefined) throw refuse(found);
      return;
    }
  }
  if (!first) return;
  const r = exec(
    "git",
    ["grep", "-l", "-z", "-F", '"pack_id"', commit, "--", ":(top,glob)**/*.json"],
    { cwd: folder },
  );
  if (r.status !== 0 && (r.status !== 1 || r.stderr.trim())) throw why(r, "grep");
  for (const hit of r.stdout.split("\0").filter(Boolean)) {
    const path = hit.slice(commit.length + 1);
    const { doc } = liteAdapter(0).parse(git(folder, "show", `${commit}:${path}`));
    if (packTag(doc).id !== undefined && Array.isArray(doc?.workflows)) throw refuse(path);
  }
}

const isJson = (path: string) => path.toLowerCase().endsWith(".json");
