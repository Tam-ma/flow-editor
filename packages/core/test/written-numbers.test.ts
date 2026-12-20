import { describe, expect, it } from "vitest";
import { canonicalSource, cloneTracked, trackSource, writtenNumber } from "../src/index.ts";

const read = (text: string) => trackSource(text, JSON.parse(text));

describe("numbers as a file writes them", () => {
  it("gives the text of a number that was read, until it is another", () => {
    const doc = read('{ "a": 1.0, "b": [1e2, 3], "c": "1.0" }');
    expect(writtenNumber(doc, "a")).toBe("1.0");
    expect(writtenNumber(doc.b, 0)).toBe("1e2");
    expect(writtenNumber(doc, "c")).toBeUndefined();
    expect(writtenNumber(doc, "none")).toBeUndefined();
    const copy = cloneTracked(doc);
    expect(writtenNumber(copy, "a")).toBe("1.0");
    copy.a = 2;
    expect(writtenNumber(copy, "a")).toBe("2");
    expect(writtenNumber({ a: 1 }, "a")).toBe("1");
  });

  it("compares them by value, or as written when asked to", () => {
    const [one, other] = [read('{"a":0.70,"b":1e2}'), read('{"b":1E2,"a":0.7}')];
    expect(canonicalSource(one)).toBe(canonicalSource(other));
    expect(canonicalSource(one, [], "written")).toBe('{"a":0.70,"b":1e2}');
    expect(canonicalSource(other, [], "written")).toBe('{"a":0.7,"b":1E2}');
    expect(canonicalSource(read('{"a":0.7, "b":[1]}'), ["b"], "written")).toBe('{"a":0.7}');
  });
});
