import type { ActionCatalog, Floor } from "@flow-editor/core";

const fmt = (n: number) => n.toLocaleString("en-US");

/** What holds for a level that has no name of its own: the one it falls under tells of another. */
export const BETWEEN =
  "Tamma does it on its own if your automation level is at least the action's; otherwise it asks you first.";

/**
 * An approval level in words: the named level it falls under. An entry covers every level from
 * just after the one before it up to its own, so it is the first at or above. Never the one below,
 * which would say that less is asked than is. Undefined when no entry covers it.
 * What an entry says besides its name holds for its own level alone.
 */
export function levelWords(
  level: number,
  levels: ActionCatalog["levels"],
): { name: string; about?: string } | undefined {
  const named = (levels ?? [])
    .filter((l) => l.level >= level && l.title?.trim())
    .reduce<NonNullable<typeof levels>[number] | undefined>(
      (low, l) => (low && low.level <= l.level ? low : l),
      undefined,
    );
  if (!named) return undefined;
  const about = named.level === level ? named.description : BETWEEN;
  return { name: named.title, ...(about ? { about } : {}) };
}

/** The highest automation level there is. */
const HIGHEST = 100;

/** An approval level as its number, for the details. */
export const levelNumber = (level: number): string =>
  level > HIGHEST
    ? `Never runs on its own (level ${level})`
    : `Runs on its own from automation level ${level}`;

export const effectWords = (mutating: boolean) => (mutating ? "Changes things" : "Read-only");

function range(min: number | undefined, max: number | undefined, unit = ""): string {
  const u = (n: number) => (unit ? ` ${unit}${n === 1 ? "" : "s"}` : "");
  if (min !== undefined && min === max) return `always ${fmt(min)}${u(min)}`;
  if (min !== undefined && max !== undefined) return `${fmt(min)} to ${fmt(max)}${u(max)}`;
  if (max !== undefined) return `at most ${fmt(max)}${u(max)}`;
  return min !== undefined ? `at least ${fmt(min)}${u(min)}` : "";
}

/** What a limit allows, in words. */
export function floorWords(f: Floor): string {
  return [
    range(f.min, f.max),
    range(f.minItems, f.maxItems, "item"),
    range(f.minChars, f.maxChars, "character"),
    range(f.minBytes, f.maxBytes, "byte"),
    f.chars ? `only the characters ${f.chars}` : "",
    f.zero ? "0 for no limit" : "",
    f.unset ? `below ${fmt(f.unset.below)} for not set` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

const TYPES: Record<string, string> = {
  string: "text",
  integer: "whole number",
  number: "number",
  boolean: "yes or no",
  array: "list",
  object: "group of values",
  null: "nothing",
};

const DOTNET: Record<string, string> = {
  String: "text",
  Boolean: "yes or no",
  Byte: "whole number",
  Int16: "whole number",
  Int32: "whole number",
  Int64: "whole number",
  Single: "number",
  Double: "number",
  Decimal: "number",
};

const of = (names: Record<string, string>, name: string) =>
  Object.hasOwn(names, name) ? names[name] : undefined;

/** What a value may be, by its JSON Schema or the .NET type its catalog gives. */
export function inputWords(schema: Record<string, unknown>): string {
  if (typeof schema.dotnet === "string") {
    const type = schema.dotnet.replace(/\?$/, "");
    if (type.endsWith("[]")) return `list of ${of(DOTNET, type.slice(0, -2)) ?? type.slice(0, -2)}`;
    return of(DOTNET, type) ?? type;
  }
  if (Array.isArray(schema.enum)) {
    return `one of: ${schema.enum.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(", ")}`;
  }
  const types = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter(
    (t): t is string => typeof t === "string" && t !== "null",
  );
  if (!types.length) return "any value";
  const items = schema.items as Record<string, unknown> | undefined;
  return types
    .map((t) =>
      t === "array" && items && typeof items === "object" && (items.type || items.enum)
        ? `list of ${inputWords(items)}`
        : (of(TYPES, t) ?? t),
    )
    .join(" or ");
}
