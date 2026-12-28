/** What a review is for the person: where each finding is, and what they have to answer. */
import { issueNodeId, valueText } from "@flow-editor/core";
import type { SourceContract, SourceDef } from "../sources.ts";
import { normalize, type ReviewNote } from "../store.ts";
import type { PublishReview, ReviewAnswers, ReviewFinding } from "./host.ts";
import type { FoundIn } from "./session.ts";

/**
 * The answers to a review, from what was written for its findings, by their places; null while
 * something is still to be said, and without a review. The host asks for the same.
 */
export function answersOf(
  review: PublishReview,
  reasons: ReadonlyMap<number, string>,
): ReviewAnswers | null {
  if (review.why !== null) return null;
  const kept: ReviewAnswers["kept"] = [];
  for (const [finding, { severity }] of review.findings.entries()) {
    if (severity !== "must_fix") continue;
    const reason = reasons.get(finding)?.trim();
    if (!reason) return null;
    kept.push({ finding, reason });
  }
  return { kept };
}

/**
 * The text of the pull request with the reasons as they are written now, in the order of the
 * findings: the block at its end has an empty one for each. The host puts each on one line, and
 * leaves out what may be a sign-in in a web address, and the paths of the home and the temporary
 * folder.
 */
export function withReasons(body: string, reasons: readonly string[]): string {
  const at = body.lastIndexOf("<!-- tamma-flow-review -->");
  if (at < 0) return body;
  const sign = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`;
  let i = 0;
  const filled = body.slice(at).replace(/"reason": ""/g, () => {
    const reason = JSON.stringify((reasons[i++] ?? "").trim());
    return `"reason": ${reason.replace(/[`<>&@#]/g, sign)}`;
  });
  return body.slice(0, at) + filled;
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
