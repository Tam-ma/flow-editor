// Lite packs in a flows checkout: which folder they are in, and which of them are asked about.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { liteAdapter, packTag, parseLiteVersion } from "@flow-editor/source-lite";
import { type PackPlace, readPackFolder } from "@flow-editor/source-lite/node";
import { type Exec, UsageError, whyFailed } from "./exec.ts";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The folder of Lite packs of the flows checkout `path` is in, as its `flows.json` names it; none
 * for a path that is in no flows checkout. Looks no further up than the repository.
 */
export function packFolderOf(path: string): string | undefined {
  for (let dir = path; ; dir = dirname(dir)) {
    const file = join(dir, "flows.json");
    if (existsSync(file)) {
      let folder: unknown;
      try {
        folder = JSON.parse(readFileSync(file, "utf8"))?.sources?.lite?.path;
      } catch (e) {
        throw new UsageError(`${file} cannot be read: ${message(e)}`);
      }
      if (typeof folder !== "string" || !folder) {
        throw new UsageError(`${file} names no folder for lite: give it with --flows`);
      }
      return join(dir, ...folder.split("/"));
    }
    if (existsSync(join(dir, ".git")) || dirname(dir) === dir) return undefined;
  }
}

export interface PackFolder {
  folder: string;
  /** The packs asked about: those at the paths given, or all. */
  files: PackPlace[];
  /** The rest of the folder: what was asked about is checked together with them. */
  others: PackPlace[];
  /** What is in the folder and should not be. */
  problems: { file: string; message: string }[];
}

/** Reads the folder. Each of `paths` is the folder, or something in it. */
export function readPacks(folder: string, paths: readonly string[]): PackFolder {
  for (const p of paths) {
    const from = relative(folder, p);
    if (from === ".." || from.startsWith(`..${sep}`) || join(folder, from) !== p) {
      throw new UsageError(`${p} is not in ${folder}, the folder of Lite packs`);
    }
  }
  let all: ReturnType<typeof readPackFolder>;
  try {
    all = readPackFolder(folder);
  } catch (e) {
    throw new UsageError(`no Lite packs can be read from ${folder}: ${message(e)}`);
  }
  const asked = (f: PackPlace) =>
    paths.length === 0 ||
    paths.some((p) => p === folder || f.path === p || f.path.startsWith(`${p}${sep}`));
  const files = all.files.filter(asked);
  if (files.length === 0) throw new UsageError(`no Lite packs in ${paths.join(", ") || folder}`);
  return { folder, files, others: all.files.filter((f) => !asked(f)), problems: all.problems };
}

/**
 * Refuses a folder that has nothing at `rev` when one of its packs is elsewhere there: the folder
 * was renamed, and its packs would pass for the first ones, without their history.
 */
export function refuseRenamed(exec: Exec, rev: string, packs: PackFolder): void {
  const git = (...args: string[]): string => {
    const r = exec("git", args, { cwd: packs.folder });
    if (r.status !== 0) throw new UsageError(`--base ${rev}: git ${args[0]}: ${whyFailed(r)}`);
    return r.stdout;
  };
  const ids = new Set([...packs.files, ...packs.others].map((f) => f.file.split("/")[0]));
  const commit = git("rev-parse", "--verify", `${rev}^{commit}`).trim();
  const was = git("ls-tree", "-r", "-z", "--name-only", "--full-tree", commit)
    .split("\0")
    .find((path) => {
      const [id, name] = path.split("/").slice(-2);
      if (!ids.has(id) || !name?.endsWith(".json")) return false;
      if (!parseLiteVersion(name.slice(0, -".json".length))) return false;
      // Another source may have a flow of that id.
      return packTag(liteAdapter(0).parse(git("show", `${commit}:${path}`)).doc).id === id;
    });
  if (was !== undefined) {
    throw new UsageError(
      `--base ${rev} has no packs in this folder, but it has ${was}: in a renamed folder the packs lose their history`,
    );
  }
}
