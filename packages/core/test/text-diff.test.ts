import { describe, expect, it } from "vitest";
import { diffText, insideLine, type TextBlock } from "../src/index.ts";

const apply = (blocks: TextBlock[], side: "before" | "after") =>
  blocks.flatMap((b) => (b.type === "same" ? b.lines : b[side]).map((l) => l.text)).join("\n");

describe("the text of two versions", () => {
  it("has no change when the texts are equal", () => {
    const d = diffText("a\nb\n", "a\nb\n");
    expect(d.blocks.every((b) => b.type === "same")).toBe(true);
    expect(d).toMatchObject({ added: 0, removed: 0, endings: false });
  });

  it("finds added, removed and replaced lines, with their numbers", () => {
    const d = diffText("a\nb\nc\nd", "a\nB\nc\nd\ne");
    expect(d.blocks).toEqual([
      { type: "same", lines: [{ before: 1, after: 1, text: "a" }] },
      {
        type: "change",
        before: [{ n: 2, text: "b" }],
        after: [{ n: 2, text: "B" }],
        formatting: false,
      },
      {
        type: "same",
        lines: [
          { before: 3, after: 3, text: "c" },
          { before: 4, after: 4, text: "d" },
        ],
      },
      { type: "change", before: [], after: [{ n: 5, text: "e" }], formatting: false },
    ]);
    expect(d).toMatchObject({ added: 2, removed: 1 });
  });

  it("tells a change of spacing from a change of what is said", () => {
    const d = diffText(
      '{\n  "a": [1, 2],\n  "b": 1\n}',
      '{\n  "a": [\n    1,\n    2\n  ],\n  "b": 2\n}',
    );
    const changes = d.blocks.filter((b) => b.type === "change");
    expect(changes.map((c) => c.type === "change" && c.formatting)).toEqual([false]);
    const only = diffText('{"a":[1,2]}', '{ "a": [1, 2] }').blocks;
    expect(only).toMatchObject([{ type: "change", formatting: true }]);
    // White space in a text is not spacing.
    expect(diffText('"a b"', '"ab"').blocks).toMatchObject([{ formatting: false }]);
  });

  it("does not count line endings or a byte-order mark as lines that changed", () => {
    const d = diffText("\uFEFFa\r\nb\r\n", "a\nb\n");
    expect(d).toMatchObject({ added: 0, removed: 0, endings: true });
  });

  it("gives back both texts, whatever they are", () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let i = 0; i < 300; i++) {
      const line = () => "abcde"[rnd(5)] as string;
      const a = Array.from({ length: rnd(14) }, line).join("\n");
      const b = Array.from({ length: rnd(14) }, line).join("\n");
      const { blocks } = diffText(a, b);
      expect(apply(blocks, "before")).toBe(a);
      expect(apply(blocks, "after")).toBe(b);
      // Two blocks of a kind are one.
      blocks.forEach((x, j) => {
        expect(x.type).not.toBe(blocks[j + 1]?.type);
      });
    }
  });

  it("stays quick on long texts with nothing in common", () => {
    const a = Array.from({ length: 20000 }, (_, i) => `a${i}`).join("\n");
    const b = Array.from({ length: 20000 }, (_, i) => `b${i}`).join("\n");
    const t = performance.now();
    expect(diffText(a, b).blocks).toHaveLength(1);
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it("finds the part of a line that changed", () => {
    expect(insideLine('"max": 10,', '"max": 12,')).toEqual({ start: 8, before: 9, after: 9 });
    expect(insideLine("abc", "abc")).toEqual({ start: 3, before: 3, after: 3 });
    expect(insideLine("aa", "aaa")).toEqual({ start: 2, before: 2, after: 3 });
    // A pair of code units is never cut in two.
    expect(insideLine("x😀", "x😁")).toEqual({ start: 1, before: 3, after: 3 });
  });
});
