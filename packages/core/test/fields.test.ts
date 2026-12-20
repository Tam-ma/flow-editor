import { describe, expect, it } from "vitest";
import {
  canShow,
  controlOf,
  countText,
  type Floor,
  fieldsOf,
  inputFields,
  jsonTextControl,
  outOfRange,
  rangeText,
  startOf,
  startWith,
  titleOf,
  type ValueControl,
} from "../src/index.ts";

describe("the title of a name", () => {
  it.each([
    ["maxSteps", "Max steps"],
    ["max_turns", "Max turns"],
    ["stateJson", "State"],
    ["nextStateJson", "Next state"],
    ["Json", "Json"],
    ["plan", "Plan"],
    ["baseURL", "Base URL"],
    ["PRNumber", "PR number"],
    ["step2", "Step 2"],
    ["", ""],
    ["__", "__"],
  ])("%s is %s", (name, title) => expect(titleOf(name)).toBe(title));
});

describe("the control for a JSON Schema", () => {
  it.each<[string, unknown, ValueControl]>([
    ["a text", { type: "string" }, { type: "text" }],
    ["one that may be null", { type: ["string", "null"] }, { type: "text" }],
    ["a whole number", { type: "integer", minimum: 1 }, { type: "number", integer: true, min: 1 }],
    ["a number", { type: "number", maximum: 2 }, { type: "number", max: 2 }],
    ["yes or no", { type: "boolean" }, { type: "flag" }],
    ["nothing it says", {}, { type: "any" }],
    ["no schema", undefined, { type: "any" }],
    ["either of two types", { type: ["string", "number"] }, { type: "any" }],
    [
      "a choice, of any kind of value",
      { enum: ["a", 2, null] },
      {
        type: "choice",
        options: [
          { value: "a", label: "a" },
          { value: 2, label: "2" },
        ],
      },
    ],
    [
      "a list",
      { type: "array", items: { type: "boolean" }, minItems: 1, maxItems: 3 },
      { type: "rows", item: { type: "flag" }, noun: "item", start: false, min: 1, max: 3 },
    ],
    [
      "values by name",
      { type: "object", additionalProperties: { type: "integer" } },
      {
        type: "entries",
        key: { label: "name" },
        value: { type: "number", integer: true },
        noun: "value",
        start: 0,
      },
    ],
    [
      "a group",
      { type: "object", properties: { on_time: { type: "boolean" } }, required: ["on_time"] },
      {
        type: "record",
        fields: [{ name: "on_time", label: "On time", control: { type: "flag" }, required: true }],
      },
    ],
  ])("is that of %s", (_, schema, control) => expect(controlOf(schema)).toEqual(control));

  it("of a text with JSON in it is rows when the source says what it holds", () => {
    expect(jsonTextControl({ of: { type: "array", items: { type: "string" } } })).toEqual({
      type: "jsonText",
      of: { type: "rows", item: { type: "text" }, noun: "item", start: "" },
    });
    expect(jsonTextControl({ why: "Any step fits here." })).toEqual({
      type: "jsonText",
      why: "Any step fits here.",
    });
  });

  it("takes the tighter of the schema's and the floor's limit", () => {
    const floor = { param: "n", min: 2, max: 9 } as Floor;
    expect(controlOf({ type: "integer", minimum: 1, maximum: 20 }, floor)).toMatchObject({
      min: 2,
      max: 9,
    });
    const items = { param: "n", maxItems: 4 } as Floor;
    expect(controlOf({ type: "array", maxItems: 2 }, items)).toMatchObject({ max: 2 });
  });

  it("ends for lists in lists without end, and takes what is below as anything", () => {
    let nested: unknown = { type: "string" };
    for (let i = 0; i < 50; i++) nested = { type: "array", items: nested };
    expect(JSON.stringify(controlOf(nested)).match(/"rows"/g)!.length).toBeLessThan(12);
    expect(JSON.stringify(controlOf(nested))).toContain('"any"');
  });

  it("names its fields by the schema's titles, with what it says of them", () => {
    const schema = {
      type: "object",
      properties: { a: { type: "string", title: "First", description: "What comes first." } },
    };
    expect(fieldsOf(schema)).toEqual([
      { name: "a", label: "First", control: { type: "text" }, hint: "What comes first." },
    ]);
  });
});

describe("whether a control can show a value", () => {
  const text: ValueControl = { type: "text" };
  const checks: ValueControl = { type: "checks", options: [{ value: "a", label: "A" }] };
  const choice: ValueControl = { type: "choice", options: [{ value: { to: "x" }, label: "X" }] };
  const variant: ValueControl = {
    type: "variant",
    tag: "kind",
    label: "Kind",
    variants: [{ id: "a", label: "A", fields: [], start: {} }],
  };
  it.each<[string, ValueControl, unknown, boolean]>([
    ["nothing", text, undefined, true],
    ["null", text, null, true],
    ["a text", text, "a", true],
    ["a number as a text", text, 1, false],
    ["a text as a number", { type: "number" }, "1", false],
    ["a choice by its value, whatever the order of keys", choice, { to: "x" }, true],
    ["a choice that is not offered", choice, { to: "y" }, false],
    ["ticks", checks, ["a", "b"], true],
    ["ticks of which one is there twice", checks, ["a", "a"], false],
    ["ticks that are not all texts", checks, ["a", 1], false],
    ["a group as rows", { type: "rows", item: text, noun: "item", start: "" }, {}, false],
    ["rows as a group", { type: "record", fields: [] }, [], false],
    ["one of the kinds", variant, { kind: "a" }, true],
    ["a kind it does not have", variant, { kind: "b" }, false],
    ["anything", { type: "any" }, [{}], true],
  ])("%s", (_, control, value, can) => expect(canShow(control, value)).toBe(can));
});

describe("limits in words", () => {
  it("says the range and the count", () => {
    expect(rangeText({ min: 0, max: 1 })).toBe("0 to 1");
    expect(rangeText({ min: 1 })).toBe("≥ 1");
    expect(rangeText({ max: 5 })).toBe("≤ 5");
    expect(rangeText({})).toBeUndefined();
    expect(countText({ min: 1, max: 8, noun: "child" })).toBe("1 to 8");
    expect(countText({ max: 16, noun: "call" })).toBe("at most 16");
    expect(countText({ min: 1, noun: "pool" })).toBe("at least 1");
  });

  it("says what is wrong with a number", () => {
    const share = { type: "number", min: 0, max: 1 } as const;
    expect(outOfRange(share, 0.5)).toBeUndefined();
    expect(outOfRange(share, 1.5)).toBe("This must be 0 to 1.");
    expect(outOfRange({ type: "number", integer: true }, 1.5)).toBe("This must be a whole number.");
    const revise = { ...share, notAbove: { field: "pass_at", label: "Pass at" } };
    expect(outOfRange(revise, 0.8, { pass_at: 0.7 })).toBe(
      'This may not be above "Pass at" (0.7).',
    );
    expect(outOfRange(revise, 0.7, { pass_at: 0.7 })).toBeUndefined();
  });
});

describe("what a new value starts with", () => {
  it("is within the limits, and has what a group must have", () => {
    expect(startOf({ type: "number", min: 1, max: 5 })).toBe(1);
    expect(startOf({ type: "number", max: -2 })).toBe(-2);
    expect(
      startWith([
        { name: "a", label: "A", control: { type: "text" }, required: true },
        { name: "b", label: "B", control: { type: "flag" } },
      ]),
    ).toEqual({ a: "" });
  });
});

describe("a schema that refers to itself", () => {
  it.each([
    ["its own field", { loop: { $ref: "#/properties/loop" } }],
    ["one another", { a: { $ref: "#/properties/b" }, b: { $ref: "#/properties/a" } }],
    ["the whole", { all: { $ref: "#" } }],
  ])("by %s has fields, and the editor keeps the value as text", (_, properties) => {
    const schema = { type: "object", properties };
    expect(() => inputFields(schema)).not.toThrow();
    const fields = fieldsOf(schema);
    expect(fields.map((f) => f.name)).toEqual(Object.keys(properties));
    for (const f of fields.slice(0, 2)) {
      if (Object.keys(properties).includes("all")) continue;
      expect(f.control).toEqual({ type: "any" });
    }
  });
});
