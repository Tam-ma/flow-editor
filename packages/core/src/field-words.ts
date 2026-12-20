/**
 * A field and its value as a problem names them: by the field's title and in its unit, as the
 * field shows them. The name and number the file has are for the details.
 */

import { timeIn, timeText, timeTitle } from "./times.ts";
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

/** A value of a field: a time in its best unit ("2 hours"), a number with its thousands marked. */
export function fieldValue(name: string, value: number): string {
  const unit = timeIn(name);
  if (unit && Number.isSafeInteger(value) && value > 0) return timeText(value, unit);
  return Number.isFinite(value)
    ? value.toLocaleString("en-US", { maximumFractionDigits: 20 })
    : String(value);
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
