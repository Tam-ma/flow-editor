// Every problem the Brain checks find speaks of a field by its title and of a time in its unit:
// the names and numbers the file has are for the details. Run over every file the agreement with
// Tamma has, and over a change that brings out each of the other problems.
import { type Issue, LIMIT_SENTENCE, namesShown, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import type { BrainFlow } from "../src/index.ts";
import { cases } from "./agreement/cases.ts";
import { adapter, build, catalog, changed, contract, issuesOf, step } from "./helpers.ts";

const said = (issues: readonly Issue[], doc: unknown) =>
  issues
    .map((i) => ({ message: i.message, shown: namesShown(i.message, doc, contract.schema) }))
    .filter((x) => x.shown.length);

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

type Input = { typeName: string; expression?: { type: string; value: unknown } };
const input = (d: BrainFlow, id: string, name: string) =>
  (step(d, id) as unknown as Record<string, Input>)[name] as Input;

/** A change to sample-build 1.0.0 for each problem the agreement files do not bring out, and what it says. */
const more: Record<string, [change: (d: BrainFlow) => void, says: string]> = {
  "a variable that is not named": [
    (d) => {
      input(d, "Begin", "dryRun").expression = { type: "Variable", value: {} };
    },
    "Dry run of step Begin takes a variable and does not say which",
  ],
  "a sub-flow that is not named": [
    (d) => {
      delete (step(d, "CheckIt") as unknown as Record<string, unknown>).workflowDefinitionId;
    },
    "step CheckIt does not say which flow it starts",
  ],
  "a sub-flow its versions are not given for": [
    (d) => {
      delete (d.requires as { flows: Record<string, string> }).flows["sample-check"];
    },
    "step CheckIt starts sample-check, and its sub-flows do not say which versions of it fit",
  ],
  "an input that is neither an input nor an output": [
    (d) => {
      (step(d, "Begin") as unknown as Record<string, unknown>).maxSteps = 5;
    },
    "Max steps must be an input (a type and an expression), an output (a type and where it is kept) or nothing",
  ],
  "an input of the wrong kind of variable": [
    (d) => {
      input(d, "Begin", "dryRun").expression = {
        type: "Variable",
        value: { id: "stateVariable" },
      };
    },
    "Dry run of step Begin is Boolean, and variable stateVariable is String",
  ],
  "a value of the wrong kind": [
    (d) => {
      input(d, "Begin", "dryRun").expression = { type: "Literal", value: "maybe" };
    },
    "Dry run of step Begin must be",
  ],
  "a number above its bound": [
    (d) => {
      input(d, "Begin", "maxSteps").expression = { type: "Literal", value: 100_000 };
    },
    "Step Begin: Steps before the run halts is 100,000. The most the app allows is 100.",
  ],
  "an option Elsa cannot read": [
    (d) => {
      (d as unknown as { options: Record<string, unknown> }).options.usableAsActivity = "yes";
    },
    "Usable as activity must be true, false or nothing",
  ],
};

describe("every Brain problem", () => {
  const all = cases();

  it("names no field the way the file does, in any agreement file", () => {
    const wrong = all.files.flatMap((c) =>
      said(validateText(adapter, c.text, { catalog, file: c.path }).issues, parsed(c.text)),
    );
    expect(wrong).toEqual([]);
  });

  it("names no field the way the file does, in any change of version", () => {
    const wrong = all.bumps.flatMap((c) =>
      [c.before, c.after].flatMap((t) =>
        said(validateText(adapter, t, { catalog }).issues, parsed(t)),
      ),
    );
    expect(wrong).toEqual([]);
  });

  for (const [name, [change, says]] of Object.entries(more)) {
    it(`names no field the way the file does: ${name}`, () => {
      const doc = changed(build, change);
      const issues = issuesOf(doc);
      expect(issues.map((i) => i.message).join("\n")).toContain(says);
      expect(said(issues, doc)).toEqual([]);
    });
  }

  it("says each limit as the place, the field and its value, then the limit", () => {
    const doc = changed(build, (d) => {
      input(d, "Begin", "maxSteps").expression = { type: "Literal", value: 500 };
      input(d, "Begin", "maxRounds").expression = { type: "Literal", value: 0 };
      input(d, "Begin", "retriesJson").expression = {
        type: "Literal",
        value: '{"compile":9,"test":1}',
      };
    });
    const limits = issuesOf(doc).filter((i) => i.code === "loosened-floor");
    expect(limits.length).toBeGreaterThanOrEqual(3);
    for (const i of limits) expect(i.message).toMatch(LIMIT_SENTENCE);
    expect(limits.map((i) => i.message)).toEqual(
      expect.arrayContaining([
        "Step Begin: Steps before the run halts is 500. The most the app allows is 100.",
        "Step Begin: Retries for compile is 9. The most the app allows is 5 (each stage's retry count).",
      ]),
    );
  });
});
