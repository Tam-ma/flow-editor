import type { Issue, IssueCode } from "./model.ts";

/**
 * What each kind of problem is called, in plain words: the one table for every source. The code is
 * for the command line, and for "Details" in the app.
 */
export const ISSUE_WORDS: Record<IssueCode, string> = {
  parse: "The JSON cannot be read",
  review: "Found in the review before publishing",
  schema: "A field is missing or wrong",
  "duplicate-step": "The same name is used twice",
  "unknown-action": "Unknown action",
  "unknown-target": "A route leads nowhere",
  unreachable: "This step never runs",
  "dead-end": "No way on from this step",
  "no-entry": "No first step",
  "missing-outcome": "An expected outcome never happens",
  "unknown-outcome": "The action has no such outcome",
  "unbounded-loop": "A loop without a limit",
  "unbounded-cycle": "Steps that can repeat forever",
  "invalid-loop": "A loop that cannot work",
  "unjoined-parallel": "A branch that never comes back",
  "loosened-floor": "Outside the allowed limit",
  "bad-params": "A setting of a step is wrong",
  "role-not-allowed": "This role may not do that",
  "unknown-flow": "The called flow is not known",
  "unknown-trigger": "Nothing starts the flow this way",
  "requires-flows": "The flows it starts are not the ones it lists",
  "version-bump": "The version number does not fit the change",
  "unknown-param": "Unknown value",
  "unsatisfied-range": "No version fits the one asked for",
  "engine-too-low": "The needed engine is missing or too low",
  "unsupported-kind": "This kind of step cannot be used here",
  "needs-newer-engine": "Needs a newer engine",
  "path-mismatch": "The file has the wrong name or folder",
  "built-in-id": "The id belongs to Tamma",
  contract: "The rules could not be read",
  format: "Not a format the editor knows",
};

/**
 * Where a source's own check says more than the code does (`Issue.rule`), what that is called:
 * the version rules of Lite and Brain, and a few problems the code alone says too little of.
 */
export const RULE_WORDS: Readonly<Record<string, string>> = {
  "bump-too-small": "The version number is too low for the change",
  "changelog-missing": "A note about the change is missing",
  duplicate: "Two files have the same version",
  "history-position": "The version's place in the history is wrong",
  "min-protocol": "The playbook's protocol is too old for a step",
  mutated: "A published version was changed",
  "needless-bump": "A new version without a change",
  "not-semver": "The version is not three numbers",
  "not-a-rollback": "Not really a step back to the older version",
  "older-than-published": "Not newer than the published version",
  "range-missing": "A started playbook without a version",
  removed: "A published version is gone",
  "requires-missing": "It does not say what it needs",
  "requires-too-low": "It needs a newer engine or gateway than it says",
  "requires-unverified": "What it needs cannot be checked",
  "unknown-feature": "The engine lists something the editor does not know",
  "workflow-version-reused": "The version number is used already",
};

/** A problem's name in plain words. */
export const issueWords = (issue: Pick<Issue, "code" | "rule">): string =>
  (issue.rule === undefined ? undefined : RULE_WORDS[issue.rule]) ?? ISSUE_WORDS[issue.code];
