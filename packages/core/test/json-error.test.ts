import { describe, expect, it } from "vitest";
import { parseJson, readJson } from "../src/index.ts";

/** Reports may end in a public log, so no text of a file may be in one. */
describe("text that is not JSON", () => {
  const broken = [
    '{"a": PRIVATE}',
    '{"a": "x" PRIVATE}',
    "PRIVATE",
    '{"a": "PRIVATE',
    '{"a": "PRIVATE\\q"}',
    '{"a": "PRIVATE\u0001"}',
    '{"PRIVATE" 1}',
    '[1, 2,] "PRIVATE"',
    '{"a": 01, "b": "PRIVATE"}',
    "",
  ];
  for (const text of broken) {
    it(`is named by kind and place: ${JSON.stringify(text)}`, () => {
      const { value, issues } = parseJson(text);
      expect(value).toBeUndefined();
      expect(issues).toHaveLength(1);
      const [issue] = issues;
      expect(issue).toMatchObject({ code: "parse", severity: "error" });
      expect(issue!.offset).toBeGreaterThanOrEqual(0);
      expect(issue!.message).toMatch(/^not valid JSON: /);
      for (let n = 4; n <= 7; n++) expect(issue!.message).not.toContain("PRIVATE".slice(0, n));
      expect(() => readJson(text)).toThrow(/^not valid JSON: .* at line 1, column \d+$/);
    });
  }

  it("is found at its line", () => {
    expect(() => readJson('{\n  "a": 1,\n  "b": x\n}')).toThrow(/line 3, column 8$/);
    expect(readJson('\ufeff{"a": 1}')).toEqual({ a: 1 });
  });
});
