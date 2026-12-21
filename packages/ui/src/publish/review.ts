/** What a review is for the person: where each finding is, and what they have to answer. */
import { issueNodeId, valueText } from "@flow-editor/core";
import type { SourceContract, SourceDef } from "../sources.ts";
import { normalize, type ReviewNote } from "../store.ts";
import type { PublishReview, ReviewAnswers, ReviewFinding } from "./host.ts";
import type { FoundIn } from "./session.ts";

/**
 * The answers to a review, from what was written for its findings, by their places, and for there
 * being no review; null while something is still to be said. The host asks for the same.
 */
export function answersOf(
  review: PublishReview,
  reasons: ReadonlyMap<number, string>,
  without: string,
): ReviewAnswers | null {
  const kept: ReviewAnswers["kept"] = [];
  for (const [finding, { severity }] of review.findings.entries()) {
    if (severity !== "must_fix") continue;
    const reason = reasons.get(finding)?.trim();
    if (!reason) return null;
    kept.push({ finding, reason });
  }
  const skipped = review.why === null ? null : without.trim();
  return skipped === "" ? null : { kept, skipped };
}

/** Where in a file something is. */
export interface Place {
  /** The flow of the file, by its place. */
  part: number;
  step?: string;
  /** The JSON pointer of the step, or of what there is when it is in none. */
  at: string;
}

export function placeIn(
  source: SourceDef,
  contract: SourceContract,
  text: string,
  pointer: string | null,
): Place {
  const at = pointer ?? "";
  try {
    const doc = contract.adapter(0).parse(text).doc;
    const inside = (p: string) => at === p || at.startsWith(`${p}/`);
    const part = Math.max(
      0,
      (source.parts?.(doc) ?? []).findIndex((p) => inside(p.pointer)),
    );
    const graph = contract.adapter(part).toGraph(doc, contract.catalog);
    const step = issueNodeId(
      { code: "review", severity: "error", message: "", pointer: at },
      graph,
    );
    const node = graph.nodes.find((n) => n.id === step);
    return node ? { part, step: node.id, at: node.pointer } : { part, at };
  } catch {
    // What cannot be drawn has no steps.
    return { part: 0, at };
  }
}

export const sentences = (f: ReviewFinding) => [f.message, f.change].filter(Boolean).join(" ");

/** What was found in a file, for beside its steps. */
export const notesOf = (
  source: SourceDef,
  contract: SourceContract,
  found: FoundIn,
): ReviewNote[] => {
  const text = normalize(found.text);
  return found.findings.map((f) => {
    const { at } = placeIn(source, contract, text, f.pointer);
    return {
      pointer: f.pointer ?? "",
      at,
      was: valueText(text, at),
      severity: f.severity === "must_fix" ? "error" : "info",
      message: sentences(f),
    };
  });
};
