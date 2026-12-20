/** Reading values nobody vouches for: what is not of the type asked for is left out. */
import { readValue } from "@flow-editor/core";

export const asObject = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;

export const asText = (v: unknown): string | undefined =>
  typeof v === "string" && v !== "" ? v : undefined;

/** Text, or a number as text: versions and engines are both, by source. */
export const asLabel = (v: unknown): string | undefined =>
  typeof v === "number" ? String(v) : asText(v);

/** A value that is JSON in a text, or undefined. */
export function parsed(text: string): unknown {
  try {
    return readValue(text);
  } catch {
    return undefined;
  }
}
