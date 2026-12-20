/** What changed between two versions of a document, field by field and in plain words. */
import type { Bump } from "../semver.ts";
import { canonicalSource, numberText } from "../source-text.ts";
import type { Part } from "./model.ts";

export interface Change {
  /** What it is about: `<part>/<path>`, or `route:…`. */
  key: string;
  kind: "added" | "removed" | "changed" | "moved";
  about: "flow" | "step" | "route" | "part" | "rule";
  text: string;
  step?: string;
  /** The flow of the file it is in, when several are compared. */
  part?: string;
  bump: Bump;
  /** Whether it breaks those who call the flow. */
  breaks: boolean;
  /** The version rules that say how large it is. */
  why: string[];
}

export interface CompareOptions {
  /** Whether numbers are compared by value or as they are written. */
  numbers: "value" | "written";
}

interface Walk extends CompareOptions {
  whole?: Part["whole"];
}

type Kind = Change["kind"];
type Say = (path: readonly string[], kind: Kind, text: (name: string) => string) => void;

const isObject = (v: unknown): v is object => typeof v === "object" && v !== null;
/** A field of its own: every object has a `constructor` that no file wrote. */
const get = (o: object, key: string | number): unknown =>
  Object.hasOwn(o, key) ? Reflect.get(o, key) : undefined;

/** The longest value a sentence shows whole. */
const LONGEST = 60;

/** A path as it is written in a sentence: `a.b[x].c`. */
const pathWords = (path: readonly string[]) =>
  path.reduce((s, p) => (p.startsWith("[") || s === "" ? s + p : `${s}.${p}`), "");

/** What can name the items of a list, so that they are paired wherever they are in it. */
const NAMES = ["id", "stage_id", "workflow_id", "label", "name", "kind", "type"];

function nameKey(lists: readonly (readonly unknown[])[]): string | undefined {
  return NAMES.find((key) =>
    lists.every((items) => {
      const names = items.map((x) => (isObject(x) ? get(x, key) : undefined));
      return names.every((n) => typeof n === "string") && new Set(names).size === names.length;
    }),
  );
}

/** A plain value: what it is equal by, and how it is shown. */
function plain(parent: object, key: string | number, numbers: CompareOptions["numbers"]) {
  const v = get(parent, key);
  if (typeof v !== "number") {
    const text = JSON.stringify(v) ?? "null";
    return { same: text, shown: text };
  }
  return {
    same: numberText(parent, key, numbers),
    shown: numberText(parent, key, "written"),
  };
}

const brief = (shown: string) => (shown.length <= LONGEST ? shown : undefined);

function compareValues(
  [pa, ka]: readonly [object, string | number],
  [pb, kb]: readonly [object, string | number],
  path: readonly string[],
  options: Walk,
  say: Say,
): void {
  const a = get(pa, ka);
  const b = get(pb, kb);
  const { numbers } = options;
  if (a === undefined || b === undefined) {
    if (a === b) return;
    const [parent, key] = a === undefined ? ([pb, kb] as const) : ([pa, ka] as const);
    const value = isObject(get(parent, key)) ? undefined : brief(plain(parent, key, numbers).shown);
    if (a === undefined) {
      say(path, "added", (n) => `${n} was added${value ? `: ${value}` : ""}`);
    } else {
      say(path, "removed", (n) => `${n} was removed${value ? ` (it was ${value})` : ""}`);
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    compareLists(a, b, path, options, say);
    return;
  }
  if (isObject(a) && isObject(b) && !Array.isArray(a) && !Array.isArray(b)) {
    const words = options.whole?.(a, b, path);
    if (words) {
      say(path, "changed", (n) => `${n} ${words}`);
      return;
    }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      compareValues([a, k], [b, k], [...path, k], options, say);
    }
    return;
  }
  if (isObject(a) || isObject(b)) {
    say(path, "changed", (n) => `${n} changed`);
    return;
  }
  const [was, now] = [plain(pa, ka, numbers), plain(pb, kb, numbers)];
  if (was.same === now.same) return;
  const [from, to] = [brief(was.shown), brief(now.shown)];
  say(path, "changed", (n) =>
    from !== undefined && to !== undefined
      ? `${n} changed from ${from} to ${to}`
      : typeof a === "string" && typeof b === "string"
        ? `the text of ${n} changed`
        : `${n} changed`,
  );
}

function compareLists(
  a: readonly unknown[],
  b: readonly unknown[],
  path: readonly string[],
  options: Walk,
  say: Say,
): void {
  const reordered = () => say(path, "moved", (n) => `the order of ${n} changed`);
  if (![...a, ...b].some(isObject)) {
    const items = (l: readonly unknown[]) => l.map((_, i) => plain(l, i, options.numbers));
    const [was, now] = [items(a), items(b)];
    const minus = (x: typeof was, y: typeof was) => {
      const left = y.map((i) => i.same);
      return x.filter((i) => {
        const at = left.indexOf(i.same);
        if (at >= 0) left.splice(at, 1);
        return at < 0;
      });
    };
    const [added, removed] = [minus(now, was), minus(was, now)];
    if (!added.length && !removed.length) {
      if (was.some((x, i) => x.same !== now[i]?.same)) reordered();
      return;
    }
    const list = (l: typeof was) =>
      l.map((x) => brief(x.shown) ?? `${x.shown.slice(0, LONGEST - 2)}…"`).join(", ");
    const parts = [
      ...(added.length ? [`added ${list(added)}`] : []),
      ...(removed.length ? [`removed ${list(removed)}`] : []),
    ];
    say(path, "changed", (n) => `${n}: ${parts.join(", ")}`);
    return;
  }
  const key = nameKey([a, b]);
  if (key === undefined) {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      compareValues([a, i], [b, i], [...path, `[${i + 1}]`], options, say);
    }
    return;
  }
  const names = (l: readonly unknown[]) => l.map((x) => String(get(x as object, key)));
  const [was, now] = [names(a), names(b)];
  was.forEach((name, i) => {
    const j = now.indexOf(name);
    compareValues([a, i], [b, j < 0 ? b.length : j], [...path, `[${name}]`], options, say);
  });
  now.forEach((name, j) => {
    if (!was.includes(name)) {
      compareValues([a, a.length], [b, j], [...path, `[${name}]`], options, say);
    }
  });
  const common = now.filter((n) => was.includes(n));
  if (was.filter((n) => now.includes(n)).some((n, i) => n !== common[i])) reordered();
}

/**
 * An outline in which each part has a key of its own. Two steps with one id, which a text can have
 * until its author sees to it, are told apart by their order.
 */
export function numbered(parts: readonly Part[]): Part[] {
  const seen = new Map<string, number>();
  return parts.map((p) => {
    const nth = (seen.get(p.key) ?? 0) + 1;
    seen.set(p.key, nth);
    return nth === 1 ? p : { ...p, key: `${p.key}#${nth}`, label: `${p.label} (${nth})` };
  });
}

/** The changes between two outlines: of the first one's parts in order, then what is new. */
export function compareParts(
  before: readonly Part[],
  after: readonly Part[],
  options: CompareOptions,
): Change[] {
  const out: Change[] = [];
  const change = (p: Part, key: string, kind: Kind, text: string) =>
    out.push({
      key,
      kind,
      about: p.step === undefined ? "flow" : "step",
      text,
      ...(p.step === undefined ? {} : { step: p.step }),
      bump: "patch",
      breaks: false,
      why: [],
    });
  const whole = (p: Part, kind: "added" | "removed") => {
    if (!p.paired) {
      change(p, p.key, kind, `${p.label} was ${kind}${p.detail ? ` (${p.detail})` : ""}`);
    }
  };
  const now = new Map(after.map((p) => [p.key, p]));
  const was = new Set(before.map((p) => p.key));
  for (const a of before) {
    const b = now.get(a.key);
    if (!b) {
      whole(a, "removed");
      continue;
    }
    let drawn = false;
    const say: Say = (path, kind, text) => {
      if (b.look?.is(path)) {
        drawn = true;
        return;
      }
      const name = pathWords(b.short?.(path) ?? path);
      const said = text(name);
      change(b, [b.key, ...path].join("/"), kind, b.label ? `${b.label}: ${said}` : said);
    };
    const walk = { numbers: options.numbers, ...(b.whole ? { whole: b.whole } : {}) };
    const omit = new Set([...(a.omit ?? []), ...(b.omit ?? [])]);
    for (const k of new Set([...Object.keys(a.value), ...Object.keys(b.value)])) {
      if (!omit.has(k)) compareValues([a.value, k], [b.value, k], [k], walk, say);
    }
    if (drawn && b.look) change(b, `${b.key}/look`, "moved", b.look.text);
  }
  for (const b of after) if (!was.has(b.key)) whole(b, "added");
  return out;
}

/** Whether two parts say the same, the fields compared elsewhere included. */
export const samePart = (a: Part, b: Part, numbers: CompareOptions["numbers"]) =>
  canonicalSource(a.value, [], numbers) === canonicalSource(b.value, [], numbers);
