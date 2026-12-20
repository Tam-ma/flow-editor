import { basename, dirname } from "node:path";
import { type Exec, UsageError, whyFailed } from "./exec.ts";

export interface PublishedFile {
  /** The path in the repository, relative to the folder it was looked for in. */
  path: string;
  text: string;
}

export interface Place {
  cwd: string;
  path: string;
  /** Whether folders below count too. */
  deep: boolean;
}

/**
 * Where the published packs next to a pack file are: tamma-brain keeps
 * `packs/<pack_id>/pack-*.json`, so every pack under `packs`; in any other layout, only the
 * file's own folder.
 */
export function placeOf(file: string): Place {
  const dir = dirname(file);
  const up = dirname(dir);
  return basename(up) === "packs"
    ? { cwd: up, path: ".", deep: true }
    : { cwd: dir, path: ".", deep: false };
}

/**
 * The JSON files in a place (its `path` is relative to its `cwd`) at git revision `rev`, as committed.
 * None when the revision has no such folder; anything git cannot do is a {@link UsageError}, so
 * a mistyped revision never reads as "nothing was published".
 */
export function publishedFiles(
  exec: Exec,
  rev: string,
  { cwd, path, deep }: Place,
  keep: (file: string) => boolean,
): PublishedFile[] {
  const git = (...args: string[]): string => {
    const r = exec("git", args, { cwd });
    if (r.status !== 0) throw new UsageError(`--base ${rev}: git ${args[0]}: ${whyFailed(r)}`);
    return r.stdout;
  };
  if (rev.startsWith("-")) throw new UsageError(`--base ${rev} is not a git revision`);
  const commit = git("rev-parse", "--verify", `${rev}^{commit}`).trim();
  return git("ls-tree", "-r", "-z", "--name-only", commit, "--", path)
    .split("\0")
    .filter((f) => f.endsWith(".json") && (deep || !f.includes("/")) && keep(f))
    .map((f) => ({ path: f, text: git("show", `${commit}:./${f}`) }));
}
