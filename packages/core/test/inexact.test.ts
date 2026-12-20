// The whole numbers of a JSON text that JavaScript cannot hold exactly.
import { describe, expect, it } from "vitest";
import { inexactIn, notExact } from "../src/index.ts";

describe("a whole number that cannot be written exactly", () => {
  it("is one past 2^53, and no decimal or smaller one", () => {
    expect(notExact(2 ** 53)).toBe(true);
    expect(notExact(2 ** 53 - 1)).toBe(false);
    expect(notExact(1.5)).toBe(false);
    expect(notExact("9007199254740993")).toBe(false);
  });

  it("is found in a text, outside its strings, and named", () => {
    expect(inexactIn("[9007199254740992, 9007199254740993]")).toMatch(
      /^9007199254740992 is too large to write exactly: edit it in the JSON text$/,
    );
    expect(inexactIn('{"a": -9007199254740993}')).toMatch(/^-9007199254740993 /);
    expect(inexactIn('{"9007199254740993": "9007199254740993 \\" 9007199254740993"}')).toBe(
      undefined,
    );
    expect(inexactIn("[9007199254740993.5, 1e30, 12]")).toBe(undefined);
  });

  it("is looked for in one pass, however a hostile text is made", () => {
    const hostile = [
      `"${"\\\\".repeat(200_000)}`,
      `"${'\\"'.repeat(200_000)}`,
      `${'"a'.repeat(200_000)}`,
      `-${"1".repeat(200_000)}e`,
    ];
    const start = performance.now();
    for (const text of hostile) inexactIn(text);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
