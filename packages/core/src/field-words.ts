/**
 * A field and its value as a problem names them: by the field's title and in its unit, as the
 * field shows them. The name and number the file has are for the details.
 */

import type { Floor } from "./model.ts";
import { exactIn, type StoredUnit, timeIn, timeText, timeTitle } from "./times.ts";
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

const number = (n: number) =>
  Number.isFinite(n) ? n.toLocaleString("en-US", { maximumFractionDigits: 20 }) : String(n);

/**
 * A value, as a time when it is kept in `unit`: in the best unit it is whole in ("2 hours"), and
 * never in milliseconds, which are seconds then ("1.5 seconds"); below 0 too.
 */
export function amountText(value: number, unit?: StoredUnit): string {
  if (!unit || !Number.isSafeInteger(value)) return number(value);
  if (value < 0) return `-${amountText(-value, unit)}`;
  if (value === 0) return "0 seconds";
  const text = timeText(value, unit);
  if (unit !== "ms" || !text.endsWith(" ms")) return text;
  const s = exactIn(value, "ms", "s") ?? String(value / 1000);
  return `${number(Number(s))} ${s === "1" ? "second" : "seconds"}`;
}

/** A value of a field, by its name: a time when the name says it is one. */
export const fieldValue = (name: string, value: number): string => amountText(value, timeIn(name));

/**
 * What a number does wrong against a limit, in words that follow its name or the value
 * ("is above what the app allows, 2 days"), or null when it keeps to it. The same under a field
 * and in a problem.
 */
export function boundText(f: Floor, value: number, unit?: StoredUnit): string | null {
  if (value === 0 && f.zero === "unbounded") return null;
  if (f.unset !== undefined && value < f.unset.below) return null;
  const said = (n: number) => amountText(n, unit);
  if (f.max !== undefined && value > f.max) return `is above what the app allows, ${said(f.max)}`;
  if (f.min !== undefined && value < f.min) {
    const zero = f.zero === "unbounded" ? " (0 means no limit)" : "";
    return `is below what the app needs, ${said(f.min)}${zero}`;
  }
  return null;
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
