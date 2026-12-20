import { spawnSync } from "node:child_process";

export interface ExecResult {
  /** The exit code; null when the process did not start or was killed. */
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

/** Runs a program with arguments, never through a shell. */
export type Exec = (
  cmd: string,
  args: string[],
  /** `env` is added to this process's own environment. */
  opts: { cwd: string; env?: Record<string, string> },
) => ExecResult;

export const defaultExec: Exec = (cmd, args, opts) => {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd,
    ...(opts.env ? { env: { ...process.env, ...opts.env } } : {}),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: r.status,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    ...(r.error ? { error: r.error } : {}),
  };
};

/** Why a command failed, from what it left behind. */
export const whyFailed = (r: ExecResult): string =>
  r.error?.message ??
  (r.stderr.trim().split(/\r?\n/).slice(-5).join(" | ") ||
    (r.status === null ? "it was stopped" : `exit code ${r.status}`));

/** A wrong call: the CLI prints the message and exits 2. */
export class UsageError extends Error {}
