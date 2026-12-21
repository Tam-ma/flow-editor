/** Times: kept in the file in milliseconds or seconds, shown in the unit that reads best. */
import { describe, expect, it } from "vitest";
import {
  bestUnit,
  canShow,
  exactIn,
  fieldsOf,
  outOfRange,
  readTime,
  startOf,
  TYPE_WORDS,
  timeIn,
  timeOf,
  timeRange,
  timeText,
  timeTitle,
  typeWord,
} from "../src/index.ts";

describe("what a name says of a time", () => {
  it.each([
    ["run_ttl_ms", "ms"],
    ["duration_ms", "ms"],
    ["backoff_ms", "ms"],
    ["deadline_ms", "ms"],
    ["delayMs", "ms"],
    ["waitSeconds", "s"],
    ["timeoutSeconds", "s"],
    ["skip_if_completed_within_secs", "s"],
    ["max_items", undefined],
    ["maxItems", undefined],
    ["items", undefined],
    ["ms", undefined],
    ["seconds", undefined],
  ])("%s is kept in %s", (name, unit) => expect(timeIn(name)).toBe(unit));

  it.each([
    ["run_ttl_ms", "Run time limit"],
    ["step_ttl_ms", "Step time limit"],
    ["wait_ttl_ms", "Wait time limit"],
    ["suspension_ttl_ms", "Suspension time limit"],
    ["duration_ms", "Duration"],
    ["backoff_ms", "Backoff"],
    ["deadline_ms", "Deadline"],
    ["waitSeconds", "Wait"],
    ["Wait seconds", "Wait"],
    ["Timeout (ms)", "Timeout"],
    ["skip_if_completed_within_secs", "Skip if completed within"],
    ["seconds", "Seconds"],
  ])("%s is called %s", (name, title) => expect(timeTitle(name)).toBe(title));

  it("makes a time of a whole number with such a name, within its floor", () => {
    expect(
      timeOf("deadline_ms", { type: "integer", minimum: 0 }, { param: "x", max: 600_000 }),
    ).toEqual({ type: "time", unit: "ms", min: 0, max: 600_000 });
    expect(timeOf("waitSeconds", { type: ["integer", "null"] })).toEqual({
      type: "time",
      unit: "s",
    });
    const free = timeOf(
      "run_ttl_ms",
      { type: "integer" },
      {
        param: "run_ttl_ms",
        min: 60_000,
        zero: "unbounded",
      },
    );
    expect(free).toMatchObject({ min: 60_000, zero: true });
    const low = timeOf(
      "waitSeconds",
      { type: "integer" },
      {
        param: "waitSeconds",
        min: 60,
        unset: { below: 1 },
      },
    );
    expect(low).toMatchObject({ min: 60, unset: { below: 1 } });
    // A number that may have a fraction, a text and a name that says nothing are not times.
    expect(timeOf("delay_ms", { type: "number" })).toBeUndefined();
    expect(timeOf("delay_ms", { type: "string" })).toBeUndefined();
    expect(timeOf("max_depth", { type: "integer" })).toBeUndefined();
  });

  it("gives the fields of a schema their times", () => {
    const [field] = fieldsOf({
      type: "object",
      properties: { backoff_ms: { type: "integer", minimum: 0 } },
    });
    expect(field).toMatchObject({
      label: "Backoff",
      control: { type: "time", unit: "ms", min: 0 },
    });
  });
});

describe("a time in a unit", () => {
  it("is shown in the largest unit it is whole in", () => {
    expect(bestUnit(7_200_000, "ms")).toBe("h");
    expect(bestUnit(172_800_000, "ms")).toBe("d");
    expect(bestUnit(5_400_000, "ms")).toBe("min");
    expect(bestUnit(90_500, "ms")).toBe("ms");
    expect(bestUnit(3600, "s")).toBe("h");
    expect(bestUnit(-1, "s")).toBe("s");
    expect(bestUnit(1500.5, "ms")).toBe("ms");
  });

  it("without a value, or at 0, is in the unit of its lower bound", () => {
    expect(bestUnit(undefined, "ms", 60_000)).toBe("min");
    expect(bestUnit(0, "ms", 10_000)).toBe("s");
    expect(bestUnit(undefined, "ms", 1)).toBe("s");
    expect(bestUnit(undefined, "s")).toBe("s");
  });

  it("is written out exactly, or not at all", () => {
    expect(exactIn(90_500, "ms", "s")).toBe("90.5");
    expect(exactIn(90_500, "ms", "ms")).toBe("90500");
    expect(exactIn(90_500, "ms", "min")).toBeUndefined();
    expect(exactIn(9, "ms", "h")).toBe("0.0000025");
    expect(exactIn(5_400_000, "ms", "h")).toBe("1.5");
    expect(exactIn(3600, "s", "h")).toBe("1");
    expect(exactIn(-1, "s", "s")).toBe("-1");
    expect(exactIn(1500.5, "ms", "ms")).toBe("1500.5");
    expect(exactIn(1500.5, "ms", "s")).toBeUndefined();
    expect(exactIn(2 ** 53 + 2, "ms", "ms")).toBeUndefined();
  });

  it("is read back as whole milliseconds, or refused", () => {
    expect(readTime("1.5", "h", "ms")).toEqual({ ok: true, value: 5_400_000 });
    expect(readTime(" 90.5 ", "s", "ms")).toEqual({ ok: true, value: 90_500 });
    // Not finished: it is not read as 1 minute.
    expect(readTime("1.", "min", "ms")).toEqual({ ok: false, why: "number" });
    expect(readTime("1e3", "ms", "ms")).toEqual({ ok: true, value: 1000 });
    expect(readTime("1.5e1", "s", "ms")).toEqual({ ok: true, value: 15_000 });
    expect(readTime("1e-3", "s", "ms")).toEqual({ ok: true, value: 1 });
    expect(readTime("1e", "ms", "ms")).toEqual({ ok: false, why: "number" });
    expect(readTime("-0", "ms", "ms")).toEqual({ ok: true, value: 0 });
    expect(readTime(".5", "s", "ms")).toEqual({ ok: true, value: 500 });
    expect(readTime("-1", "s", "s")).toEqual({ ok: true, value: -1 });
    expect(readTime("0", "d", "ms")).toEqual({ ok: true, value: 0 });
    expect(readTime("", "s", "ms")).toEqual({ ok: true, value: undefined });
    expect(readTime("1.0005", "s", "ms")).toEqual({ ok: false, why: "whole" });
    expect(readTime("0.5", "s", "s")).toEqual({ ok: false, why: "whole" });
    expect(readTime("90,500", "ms", "ms")).toEqual({ ok: false, why: "number" });
    expect(readTime("soon", "ms", "ms")).toEqual({ ok: false, why: "number" });
    expect(readTime("-", "ms", "ms")).toEqual({ ok: false, why: "number" });
    expect(readTime("999999999999999999", "d", "ms")).toEqual({ ok: false, why: "large" });
  });

  it("is said in words", () => {
    expect(timeText(7_200_000, "ms")).toBe("2 hours");
    expect(timeText(60_000, "ms")).toBe("1 minute");
    expect(timeText(90_500, "ms")).toBe("90,500 ms");
    expect(timeText(1, "ms")).toBe("1 ms");
    expect(timeText(3600, "s")).toBe("1 hour");
    expect(timeText(-1, "s")).toBe("-1 seconds");
    expect(timeText(1500.5, "ms")).toBe("1,500.5 ms");
  });

  it("has its bounds said in words", () => {
    expect(timeRange({ unit: "ms", min: 60_000, max: 172_800_000 })).toBe("1 minute to 2 days");
    expect(timeRange({ unit: "s", min: 60, max: 86_400 })).toBe("1 minute to 1 day");
    expect(timeRange({ unit: "ms", max: 600_000 })).toBe("at most 10 minutes");
    expect(timeRange({ unit: "ms", min: 10_000 })).toBe("at least 10 seconds");
    // That a time is not below nothing goes without saying.
    expect(timeRange({ unit: "ms", min: 0 })).toBeUndefined();
    expect(timeRange({ unit: "ms", min: 1 })).toBeUndefined();
  });
});

describe("a time control", () => {
  const limit = {
    type: "time",
    unit: "ms",
    min: 60_000,
    max: 172_800_000,
    zero: true,
  } as const;

  it("shows a number, and keeps anything else as text", () => {
    expect(canShow(limit, 60_000)).toBe(true);
    expect(canShow(limit, undefined)).toBe(true);
    expect(canShow(limit, "2h")).toBe(false);
    expect(canShow(limit, [1])).toBe(false);
  });

  it("checks the milliseconds against its bounds", () => {
    expect(outOfRange(limit, 60_000)).toBeUndefined();
    expect(outOfRange(limit, 0)).toBeUndefined();
    expect(outOfRange(limit, 59_999)).toBe("This must be 1 minute to 2 days.");
    expect(outOfRange(limit, 172_800_001)).toBe("This must be 1 minute to 2 days.");
    expect(outOfRange({ type: "time", unit: "ms", min: 1 }, 0)).toBe("This must be at least 1 ms.");
    expect(outOfRange({ type: "time", unit: "ms" }, 1.5)).toBe(
      "This must be a whole number of milliseconds.",
    );
    // Whole, but past what is read exactly.
    expect(outOfRange({ type: "time", unit: "ms" }, 2 ** 53 + 2)).toBe(
      "This is too large to be read exactly.",
    );
    const wait = { type: "time", unit: "s", min: 60, unset: { below: 1 } } as const;
    expect(outOfRange(wait, -1)).toBeUndefined();
    expect(outOfRange(wait, 30)).toBe("This must be at least 1 minute.");
  });

  it("starts within its bounds", () => {
    expect(startOf(limit)).toBe(60_000);
    expect(startOf({ type: "time", unit: "s" })).toBe(0);
  });

  it("does not insert commas into scientific notation in timeText", () => {
    expect(timeText(1e-7, "ms")).toBe("1e-7 ms");
    expect(timeText(1e21, "ms")).toBe("1e+21 ms");
    expect(timeText(-1e-7, "s")).toBe("-1e-7 seconds");
  });
});

describe("the words for a type", () => {
  it("are plain, and keep number and whole number apart", () => {
    expect(TYPE_WORDS).toEqual({
      string: "Text",
      number: "Number",
      integer: "Whole number",
      boolean: "Yes or no",
      array: "List",
      object: "Group",
    });
    expect(typeWord("integer")).toBe("Whole number");
    expect(typeWord(undefined)).toBe("Any type");
    expect(typeWord("date")).toBe("date");
    expect(typeWord(["string", "null"])).toBe('["string","null"]');
    expect(typeWord("constructor")).toBe("constructor");
  });
});
