import { describe, expect, it } from "vitest";
import { ISSUE_CODES, ISSUE_WORDS, issueWords, RULE_WORDS } from "../src/index.ts";

/** Words of the people who make the editor, not of the ones who use it. */
const JARGON =
  /checkout|catalog|schema|contract|semver|stub|floor|ceiling|bump|parse|pointer|origin|-/i;

describe("the words for problems", () => {
  it("are there for every code, each with its own", () => {
    for (const code of ISSUE_CODES) {
      const words = ISSUE_WORDS[code];
      expect(words, code).toMatch(/^[A-Z].{5,}[a-z]$/);
      expect(words, code).not.toMatch(JARGON);
    }
    expect(new Set(Object.values(ISSUE_WORDS)).size).toBe(ISSUE_CODES.length);
    expect(Object.keys(ISSUE_WORDS).sort()).toEqual([...ISSUE_CODES].sort());
  });

  it("claim no more than every check with the code establishes", () => {
    // A flow chosen by a variable is only unknown; a nested Brain activity may run elsewhere;
    // Lite's playbooks have names too.
    expect(ISSUE_WORDS["unknown-flow"]).not.toMatch(/does not exist/);
    expect(ISSUE_WORDS["unsupported-kind"]).not.toMatch(/no engine/i);
    expect(ISSUE_WORDS["duplicate-step"]).not.toMatch(/step/i);
  });

  it("are plain for the rules of a source too", () => {
    for (const [rule, words] of Object.entries(RULE_WORDS)) {
      expect(words, rule).toMatch(/^[A-Z].{5,}[a-z]$/);
      expect(words, rule).not.toMatch(JARGON);
    }
  });

  it("are their own for a feature the engine lists that is not known, and a protocol too low", () => {
    const unknown = issueWords({ code: "contract", rule: "unknown-feature" });
    expect(unknown).not.toBe(ISSUE_WORDS.contract);
    expect(unknown).toMatch(/engine/i);
    const protocol = issueWords({ code: "format", rule: "min-protocol" });
    expect(protocol).not.toBe(ISSUE_WORDS.format);
    expect(protocol).toMatch(/protocol/i);
  });

  it("are the rule's where a source names one, and the code's otherwise", () => {
    expect(issueWords({ code: "version-bump" })).toBe(ISSUE_WORDS["version-bump"]);
    expect(issueWords({ code: "version-bump", rule: "needless-bump" })).toBe(
      RULE_WORDS["needless-bump"],
    );
    expect(issueWords({ code: "version-bump", rule: "no-such-rule" })).toBe(
      ISSUE_WORDS["version-bump"],
    );
  });
});
