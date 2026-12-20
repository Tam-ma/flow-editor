import { type Node, parseTree } from "jsonc-parser";

/**
 * Documents that remember the text they were read from, so that writing one after an edit
 * changes only what was edited. `JSON.parse` followed by `JSON.stringify` loses what JavaScript
 * does not keep: 9007199254740993 becomes 9007199254740992, 1.0 becomes 1, "\u00b7" becomes "·",
 * and the file's own spacing goes. Each object and list of a tracked document knows its place in
 * the text; {@link writeTracked} copies that text and replaces only the values that differ.
 */
interface Origin {
  text: string;
  node: Node;
}

const origins = new WeakMap<object, Origin>();

/**
 * A list made from the items of another by taking some away or moving them: for each item, the
 * place it had there, or undefined for a new one. A number keeps its own text through that, even
 * where another item has the same value.
 */
const rearrangements = new WeakMap<object, { of: object; from: readonly (number | undefined)[] }>();
/** A tracked list's items, by the place each had in the text. */
const itemPlaces = new WeakMap<object, readonly (number | undefined)[]>();
/** The members of a container that were typed anew: they are written as they are now. */
const fresh = new WeakMap<object, Set<string>>();
const isTyped = (v: object, key: string | number) => fresh.get(v)?.has(String(key)) === true;

const isContainer = (v: unknown): v is object => typeof v === "object" && v !== null;
const rawOf = (o: Origin, n: Node) => o.text.slice(n.offset, n.offset + n.length);
const endOf = (n: Node) => n.offset + n.length;

/** The origin of a value, when it is still the kind of container it was read as. */
function originOf(v: object): Origin | undefined {
  const o = origins.get(v);
  return o && (o.node.type === "array") === Array.isArray(v) ? o : undefined;
}

/** An object's members by key; the last one counts when a key is repeated, as in JSON.parse. */
function members(n: Node): Map<string, Node> {
  const out = new Map<string, Node>();
  for (const p of n.children ?? []) {
    if (p.children?.[1]) out.set(String(p.children[0]?.value), p.children[1]);
  }
  return out;
}

/** Remembers that `value` is what `JSON.parse` reads from `text`; returns `value`. */
export function trackSource<T>(text: string, value: T): T {
  const source = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  const visit = (v: unknown, node: Node | undefined): void => {
    if (!node || !isContainer(v)) return;
    origins.set(v, { text: source, node });
    if (Array.isArray(v)) {
      v.forEach((x, i) => {
        visit(x, node.children?.[i]);
      });
    } else {
      const at = members(node);
      for (const [k, x] of Object.entries(v)) visit(x, at.get(k));
    }
  };
  try {
    visit(value, parseTree(source));
  } catch {
    // too deep to walk: the document is written from its values
  }
  return value;
}

/** A deep copy that remembers the same text. */
export function cloneTracked<T>(value: T): T {
  if (!isContainer(value)) return value;
  const copy = Array.isArray(value)
    ? value.map(cloneTracked)
    : Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneTracked(v)]));
  const o = origins.get(value);
  if (o) origins.set(copy, o);
  const places = itemPlaces.get(value);
  if (places) itemPlaces.set(copy, places);
  const moved = rearrangements.get(value);
  if (moved) rearrangements.set(copy, moved);
  const typed = fresh.get(value);
  if (typed) fresh.set(copy, new Set(typed));
  return copy as T;
}

/**
 * Says that `next` holds the items of `of` at the places `from` gives (undefined: a new item), so
 * that each keeps its own text when the list is written. Returns `next`.
 */
export function rearranged<T>(
  next: T[],
  of: readonly T[],
  from: readonly (number | undefined)[],
): T[] {
  rearrangements.set(next, { of, from });
  return next;
}

/** Says that member `key` of `container` was typed anew: it is written as it is, not as it was. */
export function typedAnew(container: object, key: string | number): void {
  const typed = fresh.get(container) ?? new Set<string>();
  typed.add(String(key));
  fresh.set(container, typed);
}

/**
 * Gives a whole number that a person set the plain spelling, also when the file has the same one
 * written as a decimal (`2.0`), which would otherwise stay as it was.
 */
export function writePlainly(parent: object, key: string): void {
  const v: unknown = Reflect.get(parent, key);
  if (!Number.isSafeInteger(v) || writtenNumber(parent, key) === String(v)) return;
  typedAnew(parent, key);
}

const same = (a: unknown, b: unknown): boolean => {
  if (!isContainer(a) || !isContainer(b)) return Object.is(a, b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  return (
    ka.length === Object.keys(b).length &&
    ka.every(
      (k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], Reflect.get(b, k)),
    )
  );
};

/**
 * The old item each new item stands for: an equal one first, then one `identify` gives the same
 * name, then, in lists of one length, the one in its place.
 */
function pairItems(
  next: readonly unknown[],
  old: readonly unknown[],
  identify: (item: unknown) => unknown,
): unknown[] {
  const free = new Set(old.keys());
  const out: unknown[] = next.map(() => undefined);
  const open = new Set(next.keys());
  const take = (i: number, match: (o: unknown, j: number) => boolean) => {
    for (const j of free) {
      if (!match(old[j], j)) continue;
      free.delete(j);
      open.delete(i);
      out[i] = old[j];
      return;
    }
  };
  for (const i of [...open]) take(i, (o, j) => j === i && same(o, next[i]));
  for (const i of [...open]) take(i, (o) => same(o, next[i]));
  for (const i of [...open]) {
    const id = identify(next[i]);
    if (id !== undefined) take(i, (o) => identify(o) === id);
  }
  if (next.length === old.length) for (const i of [...open]) take(i, (_, j) => j === i);
  return out;
}

/**
 * A whole number too large for JavaScript to hold exactly: it cannot be told from the next one
 * (9007199254740993 is read as 9007199254740992), so nothing writes it from a form.
 */
export function notExact(n: unknown): n is number {
  return Number.isInteger(n) && !Number.isSafeInteger(n);
}

const tooLarge = (n: number | string) =>
  `${n} is too large to write exactly: edit it in the JSON text`;

/**
 * Gives a value that replaces `old` the text of the parts it has in common with it: a form hands
 * back a whole object of which the person changed one field. Throws on a whole number too large
 * for JavaScript to hold exactly, rather than write another number: one that is new inside the
 * value, or the value itself, which nothing tells from the number there.
 */
export function adoptSource(
  next: unknown,
  old: unknown,
  identify: (item: unknown) => unknown = () => undefined,
): void {
  if (notExact(next)) throw new Error(tooLarge(next as number));
  adoptInside(next, old, identify);
}

function adoptInside(next: unknown, old: unknown, identify: (item: unknown) => unknown): void {
  if (typeof next === "number") {
    if (notExact(next) && !Object.is(next, old)) {
      throw new Error(tooLarge(next));
    }
    return;
  }
  if (!isContainer(next) || origins.has(next)) return;
  const from = isContainer(old) && Array.isArray(old) === Array.isArray(next) ? old : undefined;
  const o = from && origins.get(from);
  if (o) origins.set(next, o);
  if (Array.isArray(next)) {
    const moved = rearrangements.get(next);
    // The list it was made from may be a copy of this one: the same text tells.
    const known = moved && o !== undefined && origins.get(moved.of) === o;
    if (moved && known) {
      const before = itemPlaces.get(moved.of) ?? itemPlaces.get(from as object);
      itemPlaces.set(
        next,
        moved.from.map((j) => (j === undefined ? undefined : before ? before[j] : j)),
      );
    }
    const pairs =
      moved && known
        ? moved.from.map((j) => (j === undefined ? undefined : (moved.of as unknown[])[j]))
        : pairItems(next, (from as unknown[] | undefined) ?? [], identify);
    next.forEach((x, i) => {
      adoptInside(x, pairs[i], identify);
    });
  } else {
    for (const [k, x] of Object.entries(next)) {
      adoptInside(x, from && Object.hasOwn(from, k) ? Reflect.get(from, k) : undefined, identify);
    }
  }
}

/** The white space a line starts with, for the line `offset` is on. */
function indentAt(text: string, offset: number): string {
  const start = text.lastIndexOf("\n", offset - 1) + 1;
  let end = start;
  while (text[end] === " " || text[end] === "\t") end++;
  return text.slice(start, end);
}

const reindent = (s: string, from: string, to: string) =>
  from === to
    ? s
    : s
        .split("\n")
        .map((l, i) => (i > 0 && l.startsWith(from) ? to + l.slice(from.length) : l))
        .join("\n");

interface Layout {
  /** The indentation of the line a value starts on, or null to write on one line. */
  indent: string | null;
  unit: string;
  /** After a colon or comma on one line: a space, or nothing in minified text. */
  gap: string;
}

function write(v: unknown, at: Layout): string {
  if (!isContainer(v)) return JSON.stringify(v) ?? "null";
  const o = originOf(v);
  if (o) {
    const own = indentAt(o.text, o.node.offset);
    return reindent(rewrite(v, o, at), own, at.indent ?? own);
  }
  const list = Array.isArray(v);
  const inner = at.indent === null ? at : { ...at, indent: at.indent + at.unit };
  const items = list
    ? v.map((x) => write(x, inner))
    : Object.entries(v)
        .filter(([, x]) => x !== undefined)
        .map(([k, x]) => `${JSON.stringify(k)}:${at.gap}${write(x, inner)}`);
  const [open, close] = list ? "[]" : "{}";
  if (items.length === 0) return `${open}${close}`;
  return at.indent === null
    ? `${open}${items.join(`,${at.gap}`)}${close}`
    : `${open}\n${inner.indent}${items.join(`,\n${inner.indent}`)}\n${at.indent}${close}`;
}

/** A container's own text with the members that differ replaced, removed or added. */
function rewrite(v: object, o: Origin, at: Layout): string {
  const { text, node } = o;
  const old = node.children ?? [];
  const first = old[0];
  const last = old[old.length - 1];
  const open = first ? text.slice(node.offset, first.offset) : rawOf(o, node).slice(0, 1);
  const multiline = first ? open.includes("\n") : at.indent !== null;
  const own = indentAt(text, node.offset);
  const inner: Layout = {
    ...at,
    indent: !multiline ? null : first ? indentAt(text, first.offset) : own + at.unit,
  };
  /** The layout where `n` already is: what stays in place keeps its indentation, however odd. */
  const there = (n: Node): Layout =>
    inner.indent === null ? inner : { ...inner, indent: indentAt(text, n.offset) };
  /** One value in the place of `was`: the old text when it has not changed. */
  const typed = fresh.get(v);
  const value = (x: unknown, was: Node, key: string): string => {
    if (isContainer(x) || was.children || typed?.has(key)) return write(x, there(was));
    const raw = rawOf(o, was);
    return Object.is(JSON.parse(raw), x) ? raw : write(x, there(was));
  };

  // What is left, in order: each member's text, and its place in the old text if it had one.
  const out: { s: string; was: number }[] = [];
  if (Array.isArray(v)) {
    const places = new Map(old.map((n, i) => [n, i]));
    const free = new Set(old.flatMap((n, i) => (n.children ? [] : [i])));
    const placed = itemPlaces.get(v);
    v.forEach((x, i) => {
      const from = isContainer(x) ? originOf(x) : undefined;
      if (from) {
        const was = places.get(from.node);
        out.push({
          s: write(x, was === undefined ? inner : there(from.node)),
          was: was ?? -1,
        });
        return;
      }
      const equal = (j: number) =>
        free.has(j) && Object.is(JSON.parse(rawOf(o, old[j] as Node)), x);
      // An item knows its place when it was moved; one typed anew is written as it is.
      const at = placed?.[i];
      const was =
        isContainer(x) || typed?.has(String(i))
          ? undefined
          : placed
            ? at !== undefined && equal(at)
              ? at
              : undefined
            : equal(i)
              ? i
              : [...free].find(equal);
      if (was !== undefined) free.delete(was);
      out.push({
        s: was === undefined ? write(x, inner) : rawOf(o, old[was] as Node),
        was: was ?? -1,
      });
    });
  } else {
    const kept = members(node);
    const rest = new Map(Object.entries(v).filter(([, x]) => x !== undefined));
    old.forEach((p, i) => {
      const key = String(p.children?.[0]?.value);
      const was = p.children?.[1];
      if (!was || !rest.has(key)) return;
      const s =
        kept.get(key) === was
          ? text.slice(p.offset, was.offset) + value(rest.get(key), was, key)
          : rawOf(o, p); // an earlier copy of a repeated key
      out.push({ s, was: i });
    });
    // A new member goes after the one it follows in the object, so a first one stays first.
    const keys = out.map((m) => String(old[m.was]?.children?.[0]?.value));
    let before: string | undefined;
    for (const [k, x] of rest) {
      if (!kept.has(k)) {
        const place = before === undefined ? 0 : keys.lastIndexOf(before) + 1;
        keys.splice(place, 0, k);
        out.splice(place, 0, {
          s: `${JSON.stringify(k)}:${at.gap}${write(x, inner)}`,
          was: -1,
        });
      }
      before = k;
    }
  }

  if (out.length === 0) return first ? rawOf(o, node).at(0) + closer(node) : rawOf(o, node);
  const between = (i: number) => text.slice(endOf(old[i] as Node), (old[i + 1] as Node).offset);
  const usual =
    inner.indent !== null ? `,\n${inner.indent}` : old.length > 1 ? between(0) : `,${at.gap}`;
  let s = first ? open : inner.indent === null ? open : `${open}\n${inner.indent}`;
  out.forEach((m, i) => {
    const before = out[i - 1];
    if (before) s += before.was >= 0 && m.was === before.was + 1 ? between(before.was) : usual;
    s += m.s;
  });
  const end = inner.indent === null ? closer(node) : `\n${own}${closer(node)}`;
  return s + (last ? text.slice(endOf(last), endOf(node)) : end);
}

const closer = (n: Node) => (n.type === "array" ? "]" : "}");

/**
 * The text of a document, with LF line endings: the text it was read from, changed only where
 * the document was. One that was not read from a text is written with two spaces, as
 * `JSON.stringify` does.
 */
export function writeTracked(doc: unknown): string {
  const o = isContainer(doc) ? originOf(doc) : undefined;
  const first = o?.node.children?.[0];
  if (!o) return `${write(doc, { indent: "", unit: "  ", gap: " " })}\n`;
  const { text, node } = o;
  const multiline = !first || text.slice(node.offset, first.offset).includes("\n");
  const unit = first && multiline ? indentAt(text, first.offset) : "";
  const [key, value] = first?.children ?? [];
  const spaced = !key || !value || /\s$/.test(text.slice(endOf(key), value.offset));
  const body = write(doc, {
    indent: multiline ? indentAt(text, node.offset) : null,
    unit: unit || "  ",
    gap: spaced ? " " : "",
  });
  return text.slice(0, node.offset) + body + text.slice(endOf(node));
}

/** A value on one line, with the numbers as its file writes them, such as 9007199254740993. */
export function writtenValue(value: unknown): string {
  return write(value, { indent: null, unit: "", gap: " " });
}

/**
 * Why a JSON text cannot be taken as a value from a form: a whole number in it that JavaScript
 * cannot hold exactly, and so cannot tell from another, such as 9007199254740993. Undefined when
 * there is none.
 */
export function inexactIn(text: string): string | undefined {
  // One pass, each character once: texts are passed over, and each number is read whole.
  const digit = (i: number) =>
    i < text.length && text.charCodeAt(i) >= 48 && text.charCodeAt(i) <= 57;
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) if (text[i] === "\\") i++;
      i++;
    } else if (c === "-" || digit(i)) {
      const start = i;
      if (c === "-") i++;
      while (digit(i)) i++;
      const whole = text[i] !== "." && text[i] !== "e" && text[i] !== "E";
      while (i < text.length && /[\d.eE+-]/.test(text[i] as string)) i++;
      const t = text.slice(start, i);
      if (whole && notExact(Number(t))) return tooLarge(t);
    } else i++;
  }
  return undefined;
}

/**
 * A number as JSON tells them apart: 1 is not 1.0 (serde reads a whole number and a decimal),
 * 0.70 is 0.7, and whole numbers keep every digit up to 64 bits.
 */
function numberKey(raw: string): string {
  if (/^-?\d+$/.test(raw) && raw !== "-0") {
    const n = BigInt(raw);
    if (n >= -(2n ** 63n) && n < 2n ** 64n) return raw;
  }
  return `~${Number(raw)}`;
}

/** The text of a number, when that is what it was read from. */
const spelling = (v: number, raw: string | undefined) =>
  raw !== undefined && Object.is(JSON.parse(raw), v) ? raw : String(v);

/**
 * A number in an object or list as its file writes it, such as `1.0`, which JavaScript has as 1.
 * One that was set since is as JavaScript writes it. Undefined when there is no number.
 */
export function writtenNumber(parent: object, key: string | number): string | undefined {
  const v: unknown = Reflect.get(parent, key);
  if (typeof v !== "number") return undefined;
  const o = originOf(parent);
  const n = o && (Array.isArray(parent) ? o.node.children?.[+key] : members(o.node).get(`${key}`));
  return spelling(v, o && n && !n.children && !isTyped(parent, `${key}`) ? rawOf(o, n) : undefined);
}

/**
 * The whole numbers in a document that a reader of 64-bit integers does not take as one, each with
 * its path and its text: `2.0`, `2e0` and `-0` are read as decimals, and so is one that is too
 * large. JavaScript has them as whole numbers like any other.
 */
export function oddIntegers(value: unknown): { path: string[]; written: string }[] {
  const out: { path: string[]; written: string }[] = [];
  const visit = (v: object, path: string[]) => {
    for (const [key, x] of Object.entries(v)) {
      const at = [...path, key];
      if (isContainer(x)) visit(x, at);
      else if (Number.isInteger(x)) {
        const written = writtenNumber(v, key) as string;
        if (numberKey(written) !== written) out.push({ path: at, written });
      }
    }
  };
  if (isContainer(value)) visit(value, []);
  return out;
}

/**
 * A number in an object or list as text that is equal for two numbers that are the same: by value,
 * or as they are written (see {@link canonicalSource}).
 */
export function numberText(
  parent: object,
  key: string | number,
  numbers: "value" | "written",
): string {
  const written = writtenNumber(parent, key) ?? "null";
  return numbers === "written" ? written : numberKey(written);
}

/**
 * Text that is equal for two documents when their JSON is the same, whatever the key order and
 * spacing: numbers are compared as they were written, not as JavaScript rounds them. `omit`
 * leaves out keys of the outermost object. With `numbers` as `written`, two spellings of one
 * number differ too (0.70 and 0.7), as they do for a reader that compares the text (Brain).
 */
export function canonicalSource(
  value: unknown,
  omit: readonly string[] = [],
  numbers: "value" | "written" = "value",
): string {
  const visit = (v: unknown, raw: string | undefined, skip: readonly string[]): string => {
    if (typeof v === "number") {
      return numbers === "written" ? spelling(v, raw) : numberKey(spelling(v, raw));
    }
    if (!isContainer(v)) return JSON.stringify(v) ?? "null";
    const o = originOf(v);
    const child = (x: unknown, n: Node | undefined) =>
      visit(x, o && n && !n.children ? rawOf(o, n) : undefined, []);
    if (Array.isArray(v)) {
      return `[${v.map((x, i) => child(x, o?.node.children?.[i])).join(",")}]`;
    }
    const at = o ? members(o.node) : undefined;
    const entries = Object.entries(v)
      .filter(([k, x]) => x !== undefined && !skip.includes(k))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${child(x, isTyped(v, k) ? undefined : at?.get(k))}`);
    return `{${entries.join(",")}}`;
  };
  return visit(value, undefined, omit);
}
