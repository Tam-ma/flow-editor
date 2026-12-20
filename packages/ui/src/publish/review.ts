/** What the person has to say of a review before a publish goes out. The host asks for it too. */
import type { PublishReview, ReviewAnswers } from "./host.ts";

/**
 * The answers to a review, from what was written for its findings, by their places, and for there
 * being no review; null while something is still to be said.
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
