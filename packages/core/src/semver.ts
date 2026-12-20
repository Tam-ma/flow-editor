import semver from "semver";

export interface Version {
  major: number;
  minor: number;
  patch: number;
}

export type Bump = "none" | "patch" | "minor" | "major";

/** The largest number Desktop reads (a u32): version components and engine numbers above it are malformed. */
export const U32_MAX = 4294967295;

/**
 * Semver as npm reads it, strictly: `major.minor.patch` with no leading zeros, no prefix and
 * numbers within the safe integer range. Ranges follow npm (`^1.2`, `~1.2.3`, `1.x`, `>=1.4.0`).
 */
export function parseVersion(v: string): Version | null {
  if (typeof v !== "string") return null;
  const p = semver.parse(v, { loose: false });
  if (!p || p.prerelease.length || p.build.length || p.version !== v) return null;
  if (p.major > U32_MAX || p.minor > U32_MAX || p.patch > U32_MAX) return null;
  return { major: p.major, minor: p.minor, patch: p.patch };
}

function must(v: string): string {
  if (!parseVersion(v)) throw new Error(`not a version: ${v}`);
  return v;
}

export const formatVersion = (v: Version) => `${v.major}.${v.minor}.${v.patch}`;

export function compareVersions(a: string, b: string): number {
  return semver.compare(must(a), must(b));
}

/** The next version; null when it would leave the safe integer range. */
export function bumpVersion(v: string, bump: Exclude<Bump, "none">): string | null {
  const next = semver.inc(must(v), bump);
  return next && parseVersion(next) ? next : null;
}

const SIZES = ["patch", "minor", "major"] as const;

/**
 * The first version after `v` that is at least the bump `need`: a larger one, when a number of `v`
 * is at its largest. Null when no version is left.
 */
export function leastVersion(v: string, need: Exclude<Bump, "none">): string | null {
  for (const bump of SIZES.slice(SIZES.indexOf(need))) {
    const next = bumpVersion(v, bump);
    if (next !== null) return next;
  }
  return null;
}

/**
 * The smallest version a change of `newest` that needs `bump` may have, above every version in
 * `taken`. A change that needs none still gets a patch: a version is written once.
 */
export function nextVersion(newest: string, bump: Bump, taken: readonly string[]): string | null {
  const least = leastVersion(newest, bump === "none" ? "patch" : bump);
  const last = taken
    .filter((v) => parseVersion(v))
    .reduce<string | null>((m, v) => (m === null || compareVersions(v, m) > 0 ? v : m), null);
  if (least === null || last === null || compareVersions(least, last) > 0) return least;
  return leastVersion(last, "patch");
}

/** Whether going from `from` to `to` is at least the bump `need`. */
export function bumpsEnough(from: string, to: string, need: Bump): boolean {
  if (need === "none") return true;
  const least = leastVersion(from, need);
  return least !== null && parseVersion(to) !== null && compareVersions(to, least) >= 0;
}

/** Whether `range` can be read (and has no leading zeros). */
export function validRange(range: string): boolean {
  if (typeof range !== "string" || /(^|[^\d])0\d/.test(range)) return false;
  return semver.validRange(range, { loose: false }) !== null;
}

/** Whether `version` is in `range`. Throws on a range it cannot read. */
export function satisfies(version: string, range: string): boolean {
  if (!validRange(range)) throw new Error(`not a version range: ${range}`);
  return semver.satisfies(must(version), range);
}

export function maxSatisfying(versions: readonly string[], range: string): string | null {
  if (!validRange(range)) return null;
  return semver.maxSatisfying(
    versions.filter((v) => parseVersion(v)),
    range,
  );
}
