import { RULE_WORDS } from "@flow-editor/core";
import { expect, it } from "vitest";
import { BRAIN_VERSION_RULES } from "../src/versions.ts";

it.each(BRAIN_VERSION_RULES)("has plain words for the rule %s", (rule) => {
  expect(RULE_WORDS[rule]).toBeTruthy();
});
