/**
 * Versions and ranges as the Brain cell reads them: `major.minor.patch` with no other part and at
 * most nine digits each, and `^`, `~` or an exact version. Unlike npm, `^0.1.0` takes any 0.x from
 * 0.1.0 on.
 */
export type BrainVersion = readonly [major: number, minor: number, patch: number];

const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export function parseBrainVersion(v: unknown): BrainVersion | null {
  const m = typeof v === "string" ? VERSION.exec(v) : null;
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Below 0 when `a` is older, above 0 when it is newer. */
export function compareBrainVersions(a: BrainVersion, b: BrainVersion): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

export interface BrainRange {
  operator: "^" | "~" | "=";
  floor: BrainVersion;
}

export function parseBrainRange(range: unknown): BrainRange | null {
  if (typeof range !== "string") return null;
  const first = range[0];
  const operator = first === "^" || first === "~" ? first : "=";
  const floor = parseBrainVersion(operator === "=" ? range : range.slice(1));
  return floor && { operator, floor };
}

/** Whether `version` is in `range`; false when either cannot be read. */
export function brainSatisfies(version: string, range: string): boolean {
  const v = parseBrainVersion(version);
  const r = parseBrainRange(range);
  if (!v || !r) return false;
  const order = compareBrainVersions(v, r.floor);
  if (r.operator === "=") return order === 0;
  return order >= 0 && v[0] === r.floor[0] && (r.operator === "^" || v[1] === r.floor[1]);
}

export type BrainBump = "none" | "patch" | "minor" | "major";

const RANK: Record<BrainBump, number> = { none: 0, patch: 1, minor: 2, major: 3 };
export const atLeast = (bump: BrainBump, needed: BrainBump) => RANK[bump] >= RANK[needed];

/** The size of the step from one version to the next; `none` when it is not newer. */
export function bumpBetween(from: BrainVersion, to: BrainVersion): BrainBump {
  if (compareBrainVersions(to, from) <= 0) return "none";
  if (to[0] > from[0]) return "major";
  return to[1] > from[1] ? "minor" : "patch";
}

/** The first version that is `bump` above `from`. */
export function nextVersion([major, minor, patch]: BrainVersion, bump: BrainBump): string {
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${bump === "patch" ? patch + 1 : patch}`;
}
