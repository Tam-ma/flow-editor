export interface Version {
  major: number;
  minor: number;
  patch: number;
}

export type Bump = "none" | "patch" | "minor" | "major";

const FULL = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Reads `major.minor.patch`; an integer `N` (format-1 definitions) reads as `N.0.0`. */
export function parseVersion(v: string | number): Version | null {
  if (typeof v === "number") {
    return Number.isInteger(v) && v >= 0 ? { major: v, minor: 0, patch: 0 } : null;
  }
  const m = FULL.exec(v.trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

function must(v: string | number): Version {
  const p = parseVersion(v);
  if (!p) throw new Error(`not a version: ${v}`);
  return p;
}

export const formatVersion = (v: Version) => `${v.major}.${v.minor}.${v.patch}`;

export function compareVersions(a: string | number, b: string | number): number {
  const x = must(a);
  const y = must(b);
  return x.major - y.major || x.minor - y.minor || x.patch - y.patch;
}

export function bumpVersion(v: string | number, bump: Exclude<Bump, "none">): string {
  const p = must(v);
  if (bump === "major") return formatVersion({ major: p.major + 1, minor: 0, patch: 0 });
  if (bump === "minor") return formatVersion({ major: p.major, minor: p.minor + 1, patch: 0 });
  return formatVersion({ ...p, patch: p.patch + 1 });
}

type Cmp = (v: Version) => boolean;

const cmp = (v: Version, w: Version) => v.major - w.major || v.minor - w.minor || v.patch - w.patch;

/** One comparator: `^1.2`, `~1.2.3`, `1.x`, `*`, `>=1.4.0`, `1.2.3`. */
function comparator(raw: string): Cmp {
  if (raw === "*" || raw === "x") return () => true;
  const m = /^(\^|~|>=|<=|>|<|=)?(\d+|x|\*)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/.exec(raw);
  if (!m) throw new Error(`not a version range: ${raw}`);
  const op = m[1] ?? "";
  const parts = [m[2], m[3], m[4]];
  const wild = (p: string | undefined) => p === undefined || p === "x" || p === "*";
  const given = parts.findIndex(wild);
  const n = given === -1 ? 3 : given; // how many numbers were given
  const nums = parts.map((p) => (wild(p) ? 0 : Number(p)));
  const lo: Version = { major: nums[0] ?? 0, minor: nums[1] ?? 0, patch: nums[2] ?? 0 };
  const upper = (): Version | null => {
    // exclusive upper bound for the range
    if (op === "^") {
      if (lo.major > 0 || n === 1) return { major: lo.major + 1, minor: 0, patch: 0 };
      if (lo.minor > 0 || n === 2) return { major: 0, minor: lo.minor + 1, patch: 0 };
      return { major: 0, minor: 0, patch: lo.patch + 1 };
    }
    if (op === "~") {
      if (n === 1) return { major: lo.major + 1, minor: 0, patch: 0 };
      return { major: lo.major, minor: lo.minor + 1, patch: 0 };
    }
    if (op === "" || op === "=") {
      if (n === 1) return { major: lo.major + 1, minor: 0, patch: 0 };
      if (n === 2) return { major: lo.major, minor: lo.minor + 1, patch: 0 };
      return { major: lo.major, minor: lo.minor, patch: lo.patch + 1 };
    }
    return null;
  };
  switch (op) {
    case ">=":
      return (v) => cmp(v, lo) >= 0;
    case ">":
      return (v) => cmp(v, lo) > 0;
    case "<=":
      return (v) => cmp(v, lo) <= 0;
    case "<":
      return (v) => cmp(v, lo) < 0;
    default: {
      const hi = upper() as Version;
      return (v) => cmp(v, lo) >= 0 && cmp(v, hi) < 0;
    }
  }
}

/** Whether `version` is in `range` (comparators separated by spaces must all hold). Throws on a range it cannot read. */
export function satisfies(version: string | number, range: string): boolean {
  const v = must(version);
  const parts = range.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) throw new Error("empty version range");
  return parts.map(comparator).every((c) => c(v));
}

/** Whether a range can be read. */
export function validRange(range: string): boolean {
  try {
    satisfies("0.0.0", range);
    return true;
  } catch {
    return false;
  }
}

export function maxSatisfying(versions: readonly string[], range: string): string | null {
  const ok = versions.filter((v) => parseVersion(v) && satisfies(v, range));
  ok.sort(compareVersions);
  return ok.at(-1) ?? null;
}
