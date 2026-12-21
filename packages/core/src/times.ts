/**
 * Times. A file keeps one as a whole number of milliseconds or of seconds; the editor shows it in
 * the unit that reads best, and reads back what is typed in any unit exactly, or not at all.
 */

import type { Floor } from "./model.ts";
import { notExact } from "./source-text.ts";
import { NAME_MAX, sentenceOf, wordsOf } from "./words.ts";

/** Where a file keeps a time. */
export type StoredUnit = "ms" | "s";
export type TimeUnit = StoredUnit | "min" | "h" | "d";

interface Unit {
  id: TimeUnit;
  one: string;
  many: string;
  ms: number;
}

/** The units, smallest first, with how many milliseconds each is. */
export const TIME_UNITS: readonly Unit[] = [
  { id: "ms", one: "ms", many: "ms", ms: 1 },
  { id: "s", one: "second", many: "seconds", ms: 1000 },
  { id: "min", one: "minute", many: "minutes", ms: 60_000 },
  { id: "h", one: "hour", many: "hours", ms: 3_600_000 },
  { id: "d", one: "day", many: "days", ms: 86_400_000 },
];

const unitOf = (id: TimeUnit): Unit => TIME_UNITS.find((u) => u.id === id) as Unit;

/** The units a time kept in `stored` can be typed in: none smaller than that. */
export const unitsFor = (stored: StoredUnit): Unit[] =>
  TIME_UNITS.filter((u) => u.ms >= unitOf(stored).ms);

/** How many of `stored` one `unit` is. */
const factor = (unit: TimeUnit, stored: StoredUnit) => BigInt(unitOf(unit).ms / unitOf(stored).ms);

/**
 * Whether the name of a value says it is a time, and in what: `deadline_ms` and `delayMs` in
 * milliseconds, `waitSeconds` and `within_secs` in seconds.
 */
export function timeIn(name: string): StoredUnit | undefined {
  // Something comes before the unit: `Ms` alone names nothing.
  const ends = (all: readonly string[]) =>
    all.some((e) => name.length > e.length && name.endsWith(e));
  if (ends(["_ms", "Ms", "_millis", "Millis", "_milliseconds", "Milliseconds"])) return "ms";
  if (ends(["_sec", "_secs", "Sec", "Secs", "_seconds", "Seconds"])) return "s";
  return undefined;
}

const sentence = (name: string) => sentenceOf(wordsOf(name));

/** The units a name may end in, longest first, as `timeTitle` takes them away. */
const UNIT_ENDS = [
  "milliseconds",
  "Milliseconds",
  "seconds",
  "Seconds",
  "millis",
  "Millis",
  "secs",
  "Secs",
  "sec",
  "Sec",
  "ms",
  "Ms",
];
/** The same in brackets, in any case: `Wait (seconds)`. */
const BRACKETED = new Set(["ms", "s", "sec", "secs", "seconds", "milliseconds"]);
const space = (c: string | undefined) => c !== undefined && /\s/.test(c);

/**
 * What a time is called, without its unit, which its field shows beside it: `run_ttl_ms` is "Run
 * time limit", and `waitSeconds` and "Wait seconds" are "Wait".
 */
export function timeTitle(name: string): string {
  if (name.length > NAME_MAX) return name;
  if (name.length > 7 && name.endsWith("_ttl_ms"))
    return `${sentence(name.slice(0, -7))} time limit`;
  let bare = name;
  // A unit in brackets, with the spaces before it.
  const open = bare.lastIndexOf("(");
  if (bare.endsWith(")") && open >= 0 && BRACKETED.has(bare.slice(open + 1, -1).toLowerCase())) {
    let end = open;
    while (end > 0 && space(bare[end - 1])) end--;
    bare = bare.slice(0, end);
  }
  // Then a unit at the end, with the one mark that joins it.
  const unit = UNIT_ENDS.find((u) => bare.endsWith(u));
  if (unit) {
    bare = bare.slice(0, -unit.length);
    const last = bare.at(-1);
    if (last === "_" || space(last)) bare = bare.slice(0, -1);
  }
  return sentence(bare) || sentence(name) || name;
}

/** A time, and what it may be. */
export interface TimeControl {
  type: "time";
  /** What the file keeps it in. */
  unit: StoredUnit;
  min?: number;
  max?: number;
  /** 0 means no limit, and is always allowed. */
  zero?: true;
  /** Numbers under this one mean something else, and are always allowed. */
  unset?: { below: number };
}

const typesOf = (s: Record<string, unknown>) =>
  (Array.isArray(s.type) ? s.type : [s.type]).filter((t) => t !== "null" && t !== undefined);

const bound = (pick: (...n: number[]) => number, ...all: unknown[]) => {
  const known = all.filter((v): v is number => typeof v === "number");
  return known.length ? pick(...known) : undefined;
};

/** The control of a value whose name says it is a time, when it is a whole number. */
export function timeOf(
  name: string,
  schema: Record<string, unknown>,
  floor?: Floor,
): TimeControl | undefined {
  const unit = timeIn(name);
  const types = typesOf(schema);
  if (!unit || types.length !== 1 || types[0] !== "integer") return undefined;
  const c: TimeControl = { type: "time", unit };
  const min = bound(Math.max, schema.minimum, floor?.min);
  const max = bound(Math.min, schema.maximum, floor?.max);
  if (min !== undefined) c.min = min;
  if (max !== undefined) c.max = max;
  if (floor?.zero === "unbounded") c.zero = true;
  if (floor?.unset) c.unset = floor.unset;
  return c;
}

const whole = (v: number) => Number.isSafeInteger(v);

/** The largest unit `n` of the stored unit is a whole number of. */
const fitting = (n: number, stored: StoredUnit): TimeUnit => {
  const ms = BigInt(n) * BigInt(unitOf(stored).ms);
  const units = unitsFor(stored).reverse();
  return units.find((u) => ms % BigInt(u.ms) === 0n)?.id ?? stored;
};

/**
 * The unit a time reads best in: the largest it is whole in. Without a time, or at 0, that of its
 * lower bound; a limit is not thought of in milliseconds, so it is at least seconds then.
 */
export function bestUnit(value: number | undefined, stored: StoredUnit, min?: number): TimeUnit {
  if (value !== undefined && value !== 0) {
    return whole(value) && value > 0 ? fitting(value, stored) : stored;
  }
  const unit = min !== undefined && whole(min) && min > 0 ? fitting(min, stored) : stored;
  return unitOf(unit).ms < 1000 ? "s" : unit;
}

/** A number of the stored unit as an exact decimal of another, or undefined when it has no end. */
export function exactIn(value: number, stored: StoredUnit, unit: TimeUnit): string | undefined {
  if (!Number.isFinite(value) || notExact(value)) return undefined;
  if (unit === stored) return String(value);
  if (!whole(value)) return undefined;
  const f = factor(unit, stored);
  const n = BigInt(value);
  const sign = n < 0n ? "-" : "";
  const abs = n < 0n ? -n : n;
  const int = abs / f;
  let rest = abs % f;
  if (rest === 0n) return `${sign}${int}`;
  // The fraction ends only when what is left of the unit has no factor but 2 and 5.
  let digits = "";
  for (let i = 0; i < 24 && rest !== 0n; i++) {
    rest *= 10n;
    digits += String(rest / f);
    rest %= f;
  }
  return rest === 0n ? `${sign}${int}.${digits}` : undefined;
}

export type ReadTime =
  { ok: true; value: number | undefined } | { ok: false; why: "number" | "whole" | "large" };

const MAX = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * What is typed in `unit`, as a whole number of the stored unit. Empty is no time; a number that is
 * not finished (`1.`, `1e`) is none.
 */
export function readTime(text: string, unit: TimeUnit, stored: StoredUnit): ReadTime {
  const t = text.trim();
  if (t === "") return { ok: true, value: undefined };
  const m = /^([+-]?)(\d*)(?:\.(\d+))?(?:[eE]([+-]?\d{1,4}))?$/.exec(t);
  if (!m || (m[2] === "" && m[3] === undefined)) return { ok: false, why: "number" };
  const frac = m[3] ?? "";
  const shift = Number(m[4] ?? 0) - frac.length;
  const n = BigInt(`${m[2] || "0"}${frac}`) * factor(unit, stored);
  let v: bigint;
  if (shift >= 0) v = n * 10n ** BigInt(shift);
  else {
    const scale = 10n ** BigInt(-shift);
    if (n % scale !== 0n) return { ok: false, why: "whole" };
    v = n / scale;
  }
  if (v > MAX) return { ok: false, why: "large" };
  const value = Number(v);
  return { ok: true, value: m[1] === "-" && value !== 0 ? -value : value };
}

/** A decimal with its thousands marked: `90500` is "90,500". */
const grouped = (text: string) => {
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) return text;
  const [int = "", frac] = text.split(".");
  const sign = int.startsWith("-") ? "-" : "";
  const raw = sign ? int.slice(1) : int;
  const first = raw.length % 3 || 3;
  let digits = raw.length <= 3 ? raw : raw.slice(0, first);
  for (let i = first; i < raw.length && raw.length > 3; i += 3) digits += `,${raw.slice(i, i + 3)}`;
  return `${sign}${digits}${frac ? `.${frac}` : ""}`;
};

/** A time in words, in the largest unit it is whole in: "2 hours", "90,500 ms". */
export function timeText(value: number, stored: StoredUnit): string {
  const unit = whole(value) && value > 0 ? fitting(value, stored) : stored;
  const u = unitOf(unit);
  const n = exactIn(value, stored, unit) ?? String(value);
  return `${grouped(n)} ${n === "1" ? u.one : u.many}`;
}

/** What a time may be, in words: "1 minute to 2 days". A bound of 0 or 1 goes without saying. */
export function timeRange(c: {
  unit: StoredUnit;
  min?: number | undefined;
  max?: number | undefined;
}): string | undefined {
  const min = c.min !== undefined && c.min > 1 ? c.min : undefined;
  if (min !== undefined && c.max !== undefined) {
    return `${timeText(min, c.unit)} to ${timeText(c.max, c.unit)}`;
  }
  if (min !== undefined) return `at least ${timeText(min, c.unit)}`;
  return c.max === undefined ? undefined : `at most ${timeText(c.max, c.unit)}`;
}

/** The name of the stored unit, written out. */
export const storedWord = (unit: StoredUnit) => (unit === "ms" ? "milliseconds" : "seconds");

/** What a time does wrong, in words, or undefined. */
export function timeWrong(c: TimeControl, v: unknown): string | undefined {
  if (typeof v !== "number") return undefined;
  if (!Number.isInteger(v)) return `This must be a whole number of ${storedWord(c.unit)}.`;
  if (!whole(v)) return "This is too large to be read exactly.";
  if ((v === 0 && c.zero) || (c.unset && v < c.unset.below)) return undefined;
  const low = c.min !== undefined && v < c.min;
  const high = c.max !== undefined && v > c.max;
  if (!low && !high) return undefined;
  const range =
    c.min !== undefined && c.max !== undefined
      ? `${timeText(c.min, c.unit)} to ${timeText(c.max, c.unit)}`
      : c.min !== undefined
        ? `at least ${timeText(c.min, c.unit)}`
        : `at most ${timeText(c.max as number, c.unit)}`;
  return `This must be ${range}.`;
}
