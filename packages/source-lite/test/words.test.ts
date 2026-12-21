import { RULE_WORDS } from "@flow-editor/core";
import { expect, it } from "vitest";
import { LITE_VERSION_RULES } from "../src/versions.ts";

it.each(LITE_VERSION_RULES)("has plain words for the rule %s", (rule) => {
  expect(RULE_WORDS[rule]).toBeTruthy();
});
