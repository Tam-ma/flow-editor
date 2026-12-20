/**
 * How the inspector shows a value by what it is: one number, a choice, a list with a row for each
 * item, or a group of named fields, inside each other as deep as the value goes. A source says what
 * a field holds; the view draws it, and keeps as text whatever none of these can show.
 */
import type { Floor, JsonText } from "./model.ts";
import { inputFields } from "./schema.ts";
import { stableStringify } from "./stable.ts";
import { type TimeControl, timeOf, timeTitle, timeWrong } from "./times.ts";

/** The words a type is shown by, everywhere: the file keeps its own. */
export const TYPE_WORDS: Readonly<Record<string, string>> = {
  string: "Text",
  integer: "Whole number",
  number: "Number",
  boolean: "Yes or no",
  array: "List",
  object: "Group",
};

/** A type in words; one the editor has no words for is shown as the file writes it. */
export function typeWord(type: unknown): string {
  if (type === undefined) return "Any type";
  if (typeof type === "string")
    return Object.hasOwn(TYPE_WORDS, type) ? (TYPE_WORDS[type] as string) : type;
  return JSON.stringify(type);
}

/** One of the values a choice or a set of ticks offers. */
export interface Choice {
  value: unknown;
  label: string;
  /** What choices that belong together are listed under. */
  group?: string;
  /** As the file writes it, when the label says it otherwise. */
  written?: string;
}

export type ValueControl =
  | {
      type: "text";
      multiline?: boolean;
      mono?: boolean;
      placeholder?: string;
      /** Offered while typing; anything else can be typed too. */
      suggest?: readonly string[];
      /** Others go by it, so half of it is nothing: it is written when the person leaves it. */
      whole?: boolean;
    }
  /** Text that holds JSON: rows by `of` when that is known, else a text box, and `why`. */
  | { type: "jsonText"; of?: ValueControl; why?: string }
  | {
      type: "number";
      integer?: boolean;
      min?: number;
      max?: number;
      /** The field beside this one that it may not be above. */
      notAbove?: { field: string; label: string };
    }
  /** A time: a whole number of milliseconds or seconds, shown in the unit that reads best. */
  | TimeControl
  /** One of these. A value that is none of them is shown with the words of `other`. */
  | { type: "choice"; options: readonly Choice[]; other?: (value: unknown) => string | undefined }
  /** Yes or no; not set counts as no. */
  | { type: "flag" }
  /** A list in which each of these is or is not, and at least `min` of them are. */
  | { type: "checks"; options: readonly Choice[]; min?: number }
  | { type: "record"; fields: readonly ValueField[]; pair?: boolean }
  /** A list, with a row for each item. `unset` says what it means that there is no list. */
  | {
      type: "rows";
      item: ValueControl;
      noun: string;
      start: unknown;
      min?: number;
      max?: number;
      unset?: string;
      note?: (item: unknown) => string | undefined;
    }
  /** Values by name, with a row for each. */
  | {
      type: "entries";
      key: { label: string; placeholder?: string; suggest?: readonly string[] } & {
        options?: readonly Choice[];
      };
      value: ValueControl;
      noun: string;
      start: unknown;
    }
  /** A group whose fields depend on what its field `tag` says it is. */
  | { type: "variant"; tag: string; label: string; variants: readonly Variant[] }
  /** A value that may be anything: first what it is, then that. */
  | { type: "any" };

export interface Variant {
  id: string;
  label: string;
  fields: readonly ValueField[];
  start: Record<string, unknown>;
}

export interface ValueField {
  name: string;
  label: string;
  /** The control, or which one it is by what the group holds. */
  control: ValueControl | ((holder: Record<string, unknown>) => ValueControl);
  required?: boolean;
  hint?: string;
  /** Left out of the form while it holds this: nobody has to see what is the same everywhere. */
  usual?: unknown;
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

/** Whether two values are the same JSON, whatever the order of their keys. */
export const sameValue = (a: unknown, b: unknown): boolean =>
  stableStringify(a) === stableStringify(b);

/** A value that says nothing was chosen: some files write `null` for it. */
export const isUnset = (v: unknown): v is null | undefined => v === undefined || v === null;

/** Whether a control can show a value. What it cannot show is kept as text. */
export function canShow(c: ValueControl, v: unknown): boolean {
  if (c.type === "any" || isUnset(v)) return true;
  switch (c.type) {
    case "text":
      return typeof v === "string";
    case "jsonText":
      return typeof v === "string";
    case "number":
    case "time":
      return typeof v === "number";
    case "flag":
      return typeof v === "boolean";
    case "choice":
      return (
        typeof v === "string" ||
        c.options.some((o) => sameValue(o.value, v)) ||
        c.other?.(v) !== undefined
      );
    case "checks":
      return (
        Array.isArray(v) && new Set(v).size === v.length && v.every((x) => typeof x === "string")
      );
    case "rows":
      return Array.isArray(v);
    case "record":
    case "entries":
      return obj(v) !== undefined;
    case "variant":
      return c.variants.some((x) => x.id === obj(v)?.[c.tag]);
  }
}

const fmt = (n: number) => n.toLocaleString("en-US");

/** What a number may be, in short: `0 to 1`, `≥ 1`. */
export function rangeText(b: { min?: number; max?: number }): string | undefined {
  if (b.min !== undefined && b.max !== undefined) return `${fmt(b.min)} to ${fmt(b.max)}`;
  if (b.min !== undefined) return `≥ ${fmt(b.min)}`;
  return b.max === undefined ? undefined : `≤ ${fmt(b.max)}`;
}

/** How many of something a list may have, in short. */
export function countText(c: { min?: number; max?: number; noun: string }): string | undefined {
  if (c.max !== undefined) return c.min ? `${c.min} to ${c.max}` : `at most ${c.max}`;
  return c.min ? `at least ${c.min}` : undefined;
}

const WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g;

/**
 * A name of the file as a title: `maxSteps` and `max_steps` are "Max steps". That a text is JSON
 * (`stateJson`) is no part of what it is for.
 */
export function titleOf(name: string): string {
  const words = name.match(WORD) ?? [];
  if (words.length > 1 && words.at(-1) === "Json") words.pop();
  const text = words.map((w) => (/^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase())).join(" ");
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : name;
}

/** The JSON Schema types of a schema, without `null`. */
const typesOf = (s: Record<string, unknown>) =>
  (Array.isArray(s.type) ? s.type : [s.type]).filter((t) => t !== "null" && t !== undefined);

const num = (v: unknown) => (typeof v === "number" ? v : undefined);

const given = <T extends object>(o: T): T =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** The control of a text that holds JSON, by what the source says of it. */
export const jsonTextControl = (json: JsonText): ValueControl =>
  given({
    type: "jsonText",
    of: json.of === undefined ? undefined : controlOf(json.of),
    why: json.why,
  });

/** The larger of the lower bounds, or the smaller of the upper ones. */
const tighter = (pick: (...n: number[]) => number, ...all: unknown[]) => {
  const known = all.filter((v): v is number => typeof v === "number");
  return known.length ? pick(...known) : undefined;
};

/**
 * The control for what a JSON Schema describes, within its floor. One that says nothing the editor
 * knows is {@link ValueControl} `any`.
 */
export function controlOf(schema: unknown, floor?: Floor, depth = 0): ValueControl {
  const s = obj(schema) ?? {};
  if (Array.isArray(s.enum)) {
    return {
      type: "choice",
      options: s.enum
        .filter((v) => v !== null)
        .map((value) => ({
          value,
          label: typeof value === "string" ? value : JSON.stringify(value),
        })),
    };
  }
  const types = typesOf(s);
  if (types.length !== 1 || depth > 8) return { type: "any" };
  switch (types[0]) {
    case "string":
      return { type: "text" };
    case "integer":
    case "number":
      return given({
        type: "number",
        integer: types[0] === "integer" || undefined,
        min: tighter(Math.max, s.minimum, floor?.min),
        max: tighter(Math.min, s.maximum, floor?.max),
      });
    case "boolean":
      return { type: "flag" };
    case "array": {
      const item = controlOf(s.items, undefined, depth + 1);
      return given({
        type: "rows",
        item,
        noun: "item",
        start: startOf(item),
        min: tighter(Math.max, s.minItems, floor?.minItems),
        max: tighter(Math.min, s.maxItems, floor?.maxItems),
      });
    }
    case "object": {
      if (obj(s.properties)) return { type: "record", fields: fieldsOf(s, [], depth + 1) };
      const value = controlOf(s.additionalProperties, undefined, depth + 1);
      return {
        type: "entries",
        key: { label: "name" },
        value,
        noun: "value",
        start: startOf(value),
      };
    }
    default:
      return { type: "any" };
  }
}

/** The fields an object schema names, with the floors they have. */
export function fieldsOf(
  schema: Record<string, unknown>,
  floors: readonly Floor[] = [],
  depth = 0,
): ValueField[] {
  const { properties, required } = inputFields(schema);
  return Object.entries(properties).map(([name, s]) => {
    const floor = floors.find((f) => f.param === name);
    const time = timeOf(name, s, floor);
    const title = typeof s.title === "string" ? s.title : undefined;
    return fieldOf(
      name,
      s,
      time ?? controlOf(s, floor, depth),
      time ? timeTitle(title ?? name) : (title ?? titleOf(name)),
      required,
    );
  });
}

function fieldOf(
  name: string,
  s: Record<string, unknown>,
  control: ValueControl,
  label: string,
  required: readonly string[],
): ValueField {
  return {
    name,
    label,
    control,
    ...(required.includes(name) ? { required: true } : {}),
    ...(typeof s.description === "string" ? { hint: s.description } : {}),
  };
}

/** A value a control can start with. */
export function startOf(c: ValueControl): unknown {
  switch (c.type) {
    case "number":
    case "time":
      return Math.min(Math.max(0, c.min ?? 0), c.max ?? Number.POSITIVE_INFINITY);
    case "flag":
      return false;
    case "choice":
      return structuredClone(c.options[0]?.value ?? "");
    case "checks":
    case "rows":
      return [];
    case "entries":
      return {};
    case "record":
      return startWith(c.fields);
    case "variant":
      return structuredClone(c.variants[0]?.start ?? {});
    default:
      return "";
  }
}

/** A group with a value for each field it must have. */
export function startWith(fields: readonly ValueField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.required)
      out[f.name] = startOf(typeof f.control === "function" ? f.control(out) : f.control);
  }
  return out;
}

/** What a number, or a time, does wrong, in words, or undefined. */
export function outOfRange(
  c: Extract<ValueControl, { type: "number" | "time" }>,
  v: unknown,
  holder?: Record<string, unknown>,
): string | undefined {
  if (c.type === "time") return timeWrong(c, v);
  if (typeof v !== "number") return undefined;
  if (c.integer && !Number.isInteger(v)) return "This must be a whole number.";
  const range = rangeText(c);
  if ((c.min !== undefined && v < c.min) || (c.max !== undefined && v > c.max)) {
    return `This must be ${range}.`;
  }
  const top = c.notAbove && num(holder?.[c.notAbove.field]);
  return top !== undefined && v > top
    ? `This may not be above "${c.notAbove?.label}" (${fmt(top)}).`
    : undefined;
}
