import { describe, expect, it } from "vitest";
import { valueText } from "../src/index.ts";

const text = `{
  "flows": [
    { "id": "a" },
    {
      "id": "b",
      "say": "one\\n    two"
    }
  ]
}
`;

describe("the text of a value", () => {
  it("stands alone, at the left edge", () => {
    expect(valueText(text, "/flows/0")).toBe('{ "id": "a" }');
    expect(valueText(text, "/flows/1")).toBe('{\n  "id": "b",\n  "say": "one\\n    two"\n}');
  });

  it("is the whole text for the root, and for what cannot be read", () => {
    expect(valueText(text, "")).toBe(text);
    expect(valueText("", "/flows/1")).toBe("");
  });

  it("keeps other line endings, and lines with less room than the first", () => {
    expect(valueText('{\r\n    "a": {\r\n  "b": 1\r\n    }\r\n}', "/a")).toBe('{\r\n  "b": 1\r\n}');
  });
});
