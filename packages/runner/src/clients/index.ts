import type { SourceId } from "@flow-editor/core";
import { brain } from "./brain.ts";
import type { RunnerClient } from "./client.ts";
import { desktop } from "./desktop.ts";
import { lite } from "./lite.ts";

const CLIENTS: Readonly<Record<SourceId, RunnerClient>> = { desktop, lite, brain };

/** How the source's runner speaks. */
export const clientOf = (source: SourceId): RunnerClient => CLIENTS[source];

/** Whose runner wrote a line; null when none of them knows it for its own. */
export function sourceOfLine(line: Record<string, unknown>): SourceId | null {
  const found = (Object.keys(CLIENTS) as SourceId[]).find((s) => CLIENTS[s].wrote(line));
  return found ?? null;
}
