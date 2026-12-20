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
