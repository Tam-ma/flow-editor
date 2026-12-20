import { describe, expect, it } from "vitest";
import { pointerAt } from "../src/index.ts";

const text = `{
  "id": "x.y",
  "stages": [
    { "stage_id": "a", "params": { "n": 1 } },
    { "stage_id": "b" }
  ]
}
`;

describe("the pointer at a place in the text", () => {
  it("names the value the offset is in", () => {
    expect(pointerAt(text, text.indexOf('"n"') + 1)).toBe("/stages/0/params/n");
    expect(pointerAt(text, text.indexOf('"b"') + 1)).toBe("/stages/1/stage_id");
    expect(pointerAt(text, text.indexOf("x.y"))).toBe("/id");
  });

  it("is the root outside any value, and survives broken text", () => {
    expect(pointerAt(text, 0)).toBe("");
    expect(pointerAt('{ "a": [1, ', 9)).toBe("/a/0");
  });
});
