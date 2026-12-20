// The editor's checks agree with tamma-brain's on the same inputs: a pack tamma-brain refuses
// has an error in the editor, and a pack it accepts has none.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { liteCatalog, pinnedContract, validatePack } from "../src/index.ts";
import { build, cases } from "./agreement/cases.ts";
import { text } from "./helpers.ts";

const pinned = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../fixtures/agreement/tamma-validate.json", import.meta.url)),
    "utf8",
  ),
) as { commit: string; cases: Record<string, { code: string; message: string }[] | undefined> };

const catalog = liteCatalog(pinnedContract);

describe("agreement with tamma-brain-flows validate", () => {
  it("has tamma-brain's answer for every case, from the pinned commit", () => {
    expect(pinned.commit).toBe(pinnedContract.commit);
    expect(Object.keys(pinned.cases).sort()).toEqual(cases.map((c) => c.name).sort());
  });

  for (const c of cases) {
    it(c.name, () => {
      const tamma = pinned.cases[c.name] ?? [];
      const issues = validatePack(text(build(c)), { catalog });
      const errors = [...new Set(issues.filter((i) => i.severity === "error").map((i) => i.code))];
      expect(errors.sort()).toEqual([...c.editor].sort());
      expect(errors.length > 0, JSON.stringify(tamma)).toBe(tamma.length > 0);
    });
  }
});
