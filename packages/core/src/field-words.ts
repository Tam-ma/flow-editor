/**
 * A field and its value as a problem names them: by the field's title and in its unit, as the
 * field shows them. The name and number the file has are for the details.
 */

import type { ActionCatalog, Floor, Issue } from "./model.ts";
import { exactIn, type StoredUnit, storedWord, timeIn, timeText, timeTitle } from "./times.ts";
import { NAME_MAX, sentenceOf, wordsOf } from "./words.ts";

/**
 * What a field is called, as its field shows it: "Run time limit" for `run_ttl_ms`, "Max steps"
 * for `maxSteps`, and "Retries" for `retriesJson`, as that a text is JSON is no part of what it is
 * for.
 */
export function fieldTitle(name: string): string {
  if (timeIn(name)) return timeTitle(name);
  if (name.length > NAME_MAX) return name;
  const words = wordsOf(name);
  if (words.length > 1 && words.at(-1) === "Json") words.pop();
  return sentenceOf(words) || name;
}

/** Digits with thousands separators, in linear time without regexes. */
function groupDigits(int: string): string {
  const n = int.length;
  if (n <= 3) return int;
  const first = n % 3 || 3;
  let out = int.slice(0, first);
  for (let i = first; i < n; i += 3) out += `,${int.slice(i, i + 3)}`;
  return out;
}

/** A decimal with its thousands marked, as it is written: `90500.25` is "90,500.25". */
const grouped = (int: string, frac: string) => `${groupDigits(int)}${frac ? `.${frac}` : ""}`;

/** Strips leading zeros while keeping at least one digit (`"000"` -> `"0"`). */
function trimLeadingZeros(digits: string): string {
  let i = 0;
  while (i < digits.length - 1 && digits[i] === "0") i++;
  return digits.slice(i);
}

/** Strips trailing zeros in linear time (`"00001"` -> `"00001"`, `"1200"` -> `"12"`). */
function trimTrailingZeros(digits: string): string {
  let end = digits.length;
  while (end > 0 && digits[end - 1] === "0") end--;
  return digits.slice(0, end);
}

/** Formats a signed decimal string with thousands separators and no `Number` round-trip. */
function groupDecimal(text: string): string {
  const neg = text.startsWith("-") ? "-" : "";
  const body = neg ? text.slice(1) : text;
  const dot = body.indexOf(".");
  const int = dot < 0 ? body : body.slice(0, dot);
  const frac = dot < 0 ? "" : body.slice(dot + 1);
  return `${neg}${grouped(int, frac)}`;
}

/**
 * A value, as a time when it is kept in `unit`: in the best unit it is whole in ("2 hours"), and
 * never in milliseconds, which are seconds then ("1.5 seconds"); below 0 too.
 */
export function amountText(value: number, unit?: StoredUnit): string {
  if (!Number.isSafeInteger(value)) {
    const raw = String(value);
    return (
      exactAmount(raw, unit) ??
      (unit && Number.isFinite(value) ? `${raw} ${storedWord(unit)}` : raw)
    );
  }
  if (!unit) return groupDecimal(String(value));
  if (value < 0) return `-${amountText(-value, unit)}`;
  if (value === 0) return "0 seconds";
  const text = timeText(value, unit);
  if (unit !== "ms" || !text.endsWith(" ms")) return text;
  const s = exactIn(value, "ms", "s");
  if (s === undefined) return `${groupDecimal(String(value))} milliseconds`;
  return `${groupDecimal(s)} ${s === "1" ? "second" : "seconds"}`;
}

/**
 * A number as it is written, in its unit when it is a time, with no double in between: a bound of
 * 18446744073709551615 stays that, and 1500.5 ms is "1.5005 seconds". Undefined for what is no
 * plain decimal.
 */
export function exactAmount(text: string, unit?: StoredUnit): string | undefined {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!m) return undefined;
  const [, sign = "", int = "", frac = ""] = m;
  if (!frac && Number.isSafeInteger(Number(text))) return amountText(Number(text), unit);
  if (!unit) return `${sign}${grouped(int, frac)}`;
  // Milliseconds are said in seconds: shift the decimal point three places left as a string.
  const padded = `000${int}`;
  const whole = trimLeadingZeros(unit === "ms" ? padded.slice(0, -3) : int);
  const part = trimTrailingZeros(unit === "ms" ? `${padded.slice(-3)}${frac}` : frac);
  const neg = sign === "-" && (whole !== "0" || part !== "") ? "-" : "";
  const one = whole === "1" && !part;
  return `${neg}${grouped(whole, part)} ${one ? "second" : "seconds"}`;
}

/** An outcome as words: `depth_limit` is "depth limit"; an outcome the file names is not changed otherwise. */
export const outcomeWords = (name: string): string =>
  name.length > NAME_MAX ? name : name.replace(/_+/g, " ").trim() || name;

/** Where a step goes, for each route an engine has. */
const TARGETS: Record<string, string> = {
  goto: "going to another step",
  complete: "ending the run as complete",
  halt: "halting the run",
  escalate: "handing the run to a person",
  retry: "trying a step again",
};

/**
 * A feature of an engine's table (`field:WorkflowDef.changelog`, `kind:branch`) in words: "the
 * Changelog field", "branch steps". An action or a call goes by the catalog's title, and a kind of
 * step by `kindTitle`, else by the title of the catalog's action of that id (as Lite's catalog
 * lists its kinds of steps). A feature of a kind not known here is as the table has it.
 */
export function featureWords(
  feature: string,
  catalog?: Pick<ActionCatalog, "actions" | "triggers">,
  kindTitle?: (id: string) => string | undefined,
): string {
  const at = feature.indexOf(":");
  const [kind, id] = [feature.slice(0, at), feature.slice(at + 1)];
  if (at < 0 || !id) return feature;
  const last = id.slice(id.lastIndexOf(".") + 1);
  const action = () => catalog?.actions.find((a) => a.id === id)?.title;
  switch (kind) {
    case "field":
      return `the ${fieldTitle(last)} field`;
    case "param":
      return `the ${fieldTitle(last)} parameter`;
    case "kind":
    case "stage_kind":
      return `${(kindTitle?.(id) ?? action() ?? id).toLowerCase()} steps`;
    case "target":
      return TARGETS[id] ?? `the ${id} route`;
    case "action":
      return `the ${action() ?? id} action`;
    case "call":
      return `the ${action() ?? fieldTitle(id)} call`;
    case "delivery_action":
      return `the ${fieldTitle(id)} delivery`;
    case "template_var":
      return `the {{${id}}} template value`;
    case "event_field":
      return `the ${fieldTitle(id)} event field`;
    case "format":
      return `format ${id}`;
    case "trigger":
      return `the ${catalog?.triggers?.find((t) => t.id === id)?.title ?? id} trigger`;
    default:
      return feature;
  }
}

/** A value of a field, by its name: a time when the name says it is one. */
export const fieldValue = (name: string, value: number): string => amountText(value, timeIn(name));

/**
 * What a limit allows, when a number does not keep to it ("The most the app allows is 2 days"), or
 * null when it does. The same under a field and, after the field and its value, in a problem.
 */
export function boundText(
  f: Floor,
  value: number,
  unit?: StoredUnit,
  note?: string,
): string | null {
  if (value === 0 && f.zero === "unbounded") return null;
  if (f.unset !== undefined && value < f.unset.below) return null;
  const said = (n: number) => amountText(n, unit);
  const noted = note ? ` (${note})` : "";
  if (f.max !== undefined && value > f.max)
    return `The most the app allows is ${said(f.max)}${noted}`;
  if (f.min !== undefined && value < f.min) {
    const zero = f.zero === "unbounded" ? " (0 means no limit)" : noted;
    return `The least the app allows is ${said(f.min)}${zero}`;
  }
  return null;
}

/**
 * What every limit problem looks like: where it is, if anywhere but the flow ("Step Begin: "), the
 * field and its value, then the limit ("Steps before the run halts is 500. The most the app allows
 * is 100.").
 */
export const LIMIT_SENTENCE =
  /^(?:[A-Z][^:]*: )?[A-Z][\s\S]*? (?:is|has) [\s\S]+?\. The (?:most|least) (?:the app allows|it can be) is [\s\S]+?\.$/;

/** Where a limited value is, and its field: "step Begin" and "Retries for compile". */
export interface Limited {
  of?: string;
  field: string;
  /** What the limit means, said after it. */
  note?: string;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The start of a limit problem: "Step Begin: Retries for compile". */
export function limitedText(what: string | Limited): string {
  const { of, field } = typeof what === "string" ? { of: undefined, field: what } : what;
  return `${of ? `${capital(of)}: ` : ""}${capital(field)}`;
}

/** A field's title as its field shows it: the schema's own, a time by its own words. */
export function labelOf(name: string, title?: string): string {
  if (title === undefined) return fieldTitle(name);
  return timeIn(name) ? timeTitle(title) : title;
}

/**
 * What a text shows that only a file says: a name with `_` in it or a small letter then a capital
 * (`wait_ttl_ms`, `maxSteps`), or a time in milliseconds.
 */
export function rawWords(text: string): string[] {
  const raw =
    /\b\d[\d,.]*\s?ms\b|\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b/g;
  return [...text.matchAll(raw)].map((m) => m[0]);
}

/** Every text a value holds, and every name a field has, in a file and in its schema. */
function namesIn(doc: unknown, schema: unknown) {
  const values: string[] = [];
  const names = new Set<string>();
  const walk = (v: unknown, inSchema: boolean) => {
    if (typeof v === "string") {
      if (!inSchema) values.push(v);
    } else if (Array.isArray(v)) for (const x of v) walk(x, inSchema);
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (!inSchema) names.add(k);
        else if (k === "properties" && x && typeof x === "object" && !Array.isArray(x))
          for (const n of Object.keys(x)) names.add(n);
        else if (k === "required" && Array.isArray(x))
          for (const n of x) if (typeof n === "string") names.add(n);
        walk(x, inSchema);
      }
    }
  };
  walk(doc, false);
  walk(schema, true);
  return { values, names };
}

/**
 * What a problem shows that only the file says, as `rawWords` finds it and also a name with dots
 * or in capitals (`value.id`, `(CALLEE)`), and in quotes a field's name or what reads as one.
 * What the file holds as a whole value (a step's id, a flow it calls), a value quoted as one is
 * written (`">=2"`), and the words of a template (`{{issue.body}}`) are the person's own, and are
 * left out, as is a folder of a path it holds, and a value the source's catalog (`listed`) has for
 * them to write. A name only its prose has, such as a description, is not a value of its own.
 */
export function namesShown(
  message: string,
  doc: unknown,
  schema?: unknown,
  listed?: unknown,
): string[] {
  const { values, names } = namesIn(doc, schema);
  const whole = new Set([
    ...values.flatMap((v) => [v, ...v.split("/")]),
    ...namesIn(listed, undefined).values,
  ]);
  const held = (w: string) => whole.has(w);
  const out: string[] = [];
  const quoted = /"([^"]*)"/g;
  for (const m of message.matchAll(quoted)) {
    const w = m[1] ?? "";
    const raw = names.has(w) || rawWords(w).includes(w);
    if (raw && !held(w)) out.push(m[0]);
  }
  const plain = message.replace(quoted, " ").replace(/\{\{[^}]*\}\}/g, " ");
  const named = /(?<![\w./-])[a-z][A-Za-z0-9_]*(?:\.[a-z][A-Za-z0-9_]*)+\b|\([A-Z][A-Z0-9_]+\)/g;
  for (const w of [...rawWords(plain), ...[...plain.matchAll(named)].map((m) => m[0])]) {
    if (!held(w.replace(/^\(|\)$/g, "")) && !out.includes(w)) out.push(w);
  }
  return out;
}

const KINDS: Record<string, string> = {
  integer: "a whole number",
  number: "a number",
  string: "text",
  boolean: "true or false",
  array: "a list",
  object: "a set of fields",
  null: "nothing",
};

const listed = (words: string[]) =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/**
 * A problem the schema found, in the words of the fields: a field by its title, a bound in the
 * field's unit, a kind of value in words. Any other problem is returned as it is.
 */
export function inFieldWords(issue: Issue): Issue {
  if (issue.code !== "schema" && issue.code !== "bad-params") return issue;
  const m = issue.message;
  const field = (issue.pointer ?? "").split("/").at(-1) ?? "";
  const unit = timeIn(field);
  const said = (n: string) => exactAmount(n, unit) ?? (unit ? `${n} ${storedWord(unit)}` : n);
  const HOW = { ">=": "at least", "<=": "at most", ">": "more than", "<": "less than" };
  // Each rule: the schema's message (after what a caller put before it), and the same in words.
  const rules: [RegExp, (g: string[]) => string | undefined][] = [
    [/^(.*)missing field "([^"]+)"$/s, ([, b = "", f = ""]) => `${b}${fieldTitle(f)} is missing`],
    [
      // No field has this name, so it has no title: its words, all of them, unit too.
      /^(.*)unknown field "([^"]+)"$/s,
      ([, b = "", f = ""]) =>
        `${b}${f.length > NAME_MAX ? f : sentenceOf(wordsOf(f)) || f} is not a field here`,
    ],
    [
      /^(.*)must have propert(?:y|ies) (.+) when property (.+) is present$/s,
      ([, b = "", needs = "", f = ""]) =>
        `${b}${listed(needs.split(", ").map(fieldTitle))} must be given with ${fieldTitle(f)}`,
    ],
    [
      /^(.*)must be (>=|<=|>|<) (\S+)$/s,
      ([, b = "", op = "", n = ""]) => `${b}must be ${HOW[op as keyof typeof HOW]} ${said(n)}`,
    ],
    [
      /^(.*)must be ([a-z]+(?:,[a-z]+)*)$/s,
      ([, b = "", kinds = ""]) => {
        const each = kinds.split(",");
        return each.every((k) => KINDS[k])
          ? `${b}must be ${each.map((k) => KINDS[k]).join(" or ")}`
          : undefined;
      },
    ],
  ];
  const rule = rules.find(([re]) => re.test(m));
  const message = rule ? rule[1]([...(m.match(rule[0]) ?? [])]) : undefined;
  // What the rules said, with the file's names, stays in the details.
  return message === undefined || message === m
    ? issue
    : { ...issue, message, detail: issue.detail ?? m };
}
