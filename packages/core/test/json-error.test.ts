import { describe, expect, it } from "vitest";
import { cantRead, contractIssue, jsonOf, parseJson, readJson } from "../src/index.ts";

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
      expect(() => jsonOf(text)).toThrow(/^line 1, column \d+ isn't valid JSON$/);
      expect(readJson(text)).toEqual({ error: expect.stringMatching(/^line 1, column \d+ isn't/) });
    });
  }

  it("is found at its line", () => {
    expect(() => jsonOf('{\n  "a": 1,\n  "b": x\n}')).toThrow(
      /^line 3, column 8 isn't valid JSON$/,
    );
    expect(jsonOf('\ufeff{"a": 1}')).toEqual({ a: 1 });
  });
});

describe("a file that cannot be read", () => {
  const why = "line 2, column 3 isn't valid JSON";

  it("is named, with where in it", () => {
    expect(readJson('{\n  x"')).toEqual({ error: why });
    expect(cantRead("a.json", why)).toBe("Can't read a.json: line 2, column 3 isn't valid JSON.");
    expect(cantRead("a.json", "permission denied")).toBeUndefined();
    // A file named already is not named twice.
    expect(cantRead("a.json", `Can't read a.json: ${why}.`)).toBe(cantRead("a.json", why));
  });

  it("is a problem of every flow that says so, and that the editor's own copy is used", () => {
    expect(contractIssue("a.json", "Desktop", why)).toEqual({
      code: "contract",
      severity: "error",
      message:
        "Can't read a.json: line 2, column 3 isn't valid JSON. The editor's own copy is used.",
      pointer: "",
    });
    expect(contractIssue("a.json", "Lite", "a JSON Schema is an object").message).toBe(
      "a.json in the Lite folder cannot be used, so the editor's own copy is used: a JSON Schema is an object",
    );
  });

  it("claims no copy of a file the editor has none of", () => {
    expect(contractIssue("a.json", "Lite", why, false).message).toBe(
      "Can't read a.json: line 2, column 3 isn't valid JSON.",
    );
    expect(contractIssue("Cargo.toml", "Lite", "its version cannot be read", false).message).toBe(
      "Cargo.toml in the Lite folder cannot be used: its version cannot be read",
    );
  });
});
