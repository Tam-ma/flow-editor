/** What an outcome says of its step: it went well, it did not, or somebody has yet to say. */
export type Verdict = "good" | "bad" | "open";

const BAD = new Set([
  "fail",
  "failed",
  "failure",
  "error",
  "errored",
  "blocked",
  "exhausted",
  "denied",
  "rejected",
  "expired",
  "timeout",
  "timed_out",
  "checks_failed",
  "depth_limit",
]);

const OPEN = new Set(["revise", "needs_revision", "needs_approval", "review_approval_unknown"]);

/**
 * Every source names its outcomes in its own way, and a flow may have its own: one that is not
 * known to be bad or open only says what the step found.
 */
export function verdictOf(outcome: string | undefined): Verdict {
  const name = (outcome ?? "").replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
  return BAD.has(name) ? "bad" : OPEN.has(name) ? "open" : "good";
}
