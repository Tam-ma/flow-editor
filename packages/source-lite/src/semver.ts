/**
 * Lite's versions and ranges, as tamma-brain reads them (`tamma_brain_core::semver`). Unlike
 * Desktop, a Lite version may carry a SemVer pre-release (`2.0.0-rc.1`), ordered by SemVer
 * precedence; the core's `parseVersion` stays strict for Desktop. A range is `^1.2`, `~1.2`,
 * `=1.2.3` or `1.2.3`; a pre-release satisfies only an exact range.
 */

import type { Bump } from "@flow-editor/core";

export interface LiteVersion {
  major: bigint;
  minor: bigint;
  patch: bigint;
  /** The pre-release after `-`, empty for a release. */
  pre: string;
}

const U64_MAX = 18446744073709551615n;

function num(s: string): bigint | null {
  if (!/^(0|[1-9]\d*)$/.test(s)) return null;
  const n = BigInt(s);
  return n <= U64_MAX ? n : null;
}

const validPre = (id: string) =>
  /^[0-9A-Za-z-]+$/.test(id) && (!/^\d+$/.test(id) || num(id) !== null);

/** `major.minor.patch[-pre]`, no leading zeros, no build metadata; null when it is not one. */
export function parseLiteVersion(s: unknown): LiteVersion | null {
  if (typeof s !== "string") return null;
  const dash = s.indexOf("-");
  const core = dash < 0 ? s : s.slice(0, dash);
  const pre = dash < 0 ? "" : s.slice(dash + 1);
  if (dash >= 0 && (pre === "" || !pre.split(".").every(validPre))) return null;
  const parts = core.split(".");
  if (parts.length !== 3) return null;
  const [a, b, c] = parts.map(num);
  if (a == null || b == null || c == null) return null;
  return { major: a, minor: b, patch: c, pre };
}

export const formatLiteVersion = (v: LiteVersion) =>
  `${v.major}.${v.minor}.${v.patch}${v.pre ? `-${v.pre}` : ""}`;

const cmp = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

function comparePre(a: string, b: string): number {
  const xs = a.split(".");
  const ys = b.split(".");
  for (let i = 0; ; i++) {
    const x = xs[i];
    const y = ys[i];
    if (x === undefined && y === undefined) return 0;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = num(x);
    const ny = num(y);
    const o =
      nx !== null && ny !== null
        ? cmp(nx, ny)
        : nx !== null
          ? -1
          : ny !== null
            ? 1
            : x < y
              ? -1
              : x > y
                ? 1
                : 0;
    if (o !== 0) return o;
  }
}

/** SemVer precedence. */
export function compareLiteVersions(a: LiteVersion, b: LiteVersion): number {
  return (
    cmp(a.major, b.major) ||
    cmp(a.minor, b.minor) ||
    cmp(a.patch, b.patch) ||
    (a.pre === b.pre ? 0 : a.pre === "" ? 1 : b.pre === "" ? -1 : comparePre(a.pre, b.pre))
  );
}

/** The bump that takes `from` to `to`: null when `to` is not newer. */
export function bumpFrom(from: LiteVersion, to: LiteVersion): Bump | null {
  if (compareLiteVersions(to, from) <= 0) return null;
  if (to.major !== from.major) return "major";
  if (to.minor !== from.minor) return "minor";
  if (to.patch !== from.patch) return "patch";
  return "none"; // a pre-release to its release
}

/** The next version for a bump, within Lite's own limit; null when there is none. */
function bumped({ major, minor, patch }: LiteVersion, bump: Bump): LiteVersion | null {
  const next =
    bump === "major"
      ? { major: major + 1n, minor: 0n, patch: 0n, pre: "" }
      : bump === "minor"
        ? { major, minor: minor + 1n, patch: 0n, pre: "" }
        : { major, minor, patch: patch + 1n, pre: "" };
  return [next.major, next.minor, next.patch].every((n) => n <= U64_MAX) ? next : null;
}

/**
 * The smallest release a change of `from` that needs `bump` may have, above all of `taken`. What
 * comes after a pre-release is counted from the release it leads to. Null when there is none.
 */
export function nextLiteVersion(from: string, bump: Bump, taken: readonly string[]): string | null {
  const was = parseLiteVersion(from);
  if (!was) throw new Error(`not a version: ${from}`);
  const least = bumped(was, bump === "none" ? "patch" : bump);
  const last = taken
    .map(parseLiteVersion)
    .reduce((m, v) => (v && (!m || compareLiteVersions(v, m) > 0) ? v : m), null);
  if (!least || !last || compareLiteVersions(least, last) > 0) {
    return least && formatLiteVersion(least);
  }
  const next = last.pre ? { ...last, pre: "" } : bumped(last, "patch");
  return next && formatLiteVersion(next);
}

interface LiteRange {
  lo: LiteVersion;
  /** Exclusive; absent for an exact range. */
  hi?: LiteVersion;
}

const release = (major: bigint, minor: bigint, patch: bigint): LiteVersion => ({
  major,
  minor,
  patch,
  pre: "",
});

/** Reads a Lite range; null when tamma-brain cannot. */
export function parseLiteRange(text: unknown): LiteRange | null {
  if (typeof text !== "string") return null;
  const s = text.trim();
  const partial = (t: string) => {
    const parts = t.split(".");
    if (parts.length > 3) return null;
    const ns = parts.map(num);
    if (ns.some((n) => n === null)) return null;
    return ns as bigint[];
  };
  if (s.startsWith("^") || s.startsWith("~")) {
    const p = partial(s.slice(1));
    if (!p) return null;
    const [a, b, c] = p as [bigint, bigint | undefined, bigint | undefined];
    const lo = release(a, b ?? 0n, c ?? 0n);
    if (s.startsWith("~")) {
      return { lo, hi: b === undefined ? release(a + 1n, 0n, 0n) : release(a, b + 1n, 0n) };
    }
    const hi =
      a > 0n
        ? release(a + 1n, 0n, 0n)
        : b !== undefined && b > 0n
          ? release(0n, b + 1n, 0n)
          : b !== undefined && c !== undefined
            ? release(0n, 0n, c + 1n)
            : b !== undefined
              ? release(0n, 1n, 0n)
              : release(1n, 0n, 0n);
    return { lo, hi };
  }
  const exact = parseLiteVersion(s.startsWith("=") ? s.slice(1) : s);
  return exact ? { lo: exact } : null;
}

/** Whether `version` is in `range` (false when either cannot be read). */
export function liteSatisfies(version: unknown, range: unknown): boolean {
  const v = parseLiteVersion(version);
  const r = parseLiteRange(range);
  if (!v || !r) return false;
  if (!r.hi) return compareLiteVersions(v, r.lo) === 0;
  return v.pre === "" && compareLiteVersions(v, r.lo) >= 0 && compareLiteVersions(v, r.hi) < 0;
}
