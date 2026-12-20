import { describe, expect, it } from "vitest";
import { compareParts, trackSource } from "../src/index.ts";

const part = (value: object, omit: string[] = []) => [{ key: "flow", label: "", value, omit }];
const said = (a: object, b: object) =>
  compareParts(part(a), part(b), { numbers: "value" }).map((c) => c.text);

describe("what changed in a value, in words", () => {
  it("names the field and both values", () => {
    expect(said({ a: { max: 1 } }, { a: { max: 2 } })).toEqual(["a.max changed from 1 to 2"]);
    expect(said({}, { title: "New" })).toEqual(['title was added: "New"']);
    expect(said({ dry: true }, {})).toEqual(["dry was removed (it was true)"]);
    expect(said({ a: null }, { a: 1 })).toEqual(["a changed from null to 1"]);
  });

  it("does not print long text", () => {
    const long = "word ".repeat(30);
    expect(said({ t: long }, { t: `${long}more` })).toEqual(["the text of t changed"]);
    expect(said({}, { t: long })).toEqual(["t was added"]);
    expect(said({}, { t: { a: 1 } })).toEqual(["t was added"]);
    expect(said({ t: { a: 1 } }, { t: 3 })).toEqual(["t changed"]);
  });

  it("says what came and went in a list of plain values", () => {
    expect(said({ l: ["a", "b"] }, { l: ["b", "c"] })).toEqual(['l: added "c", removed "a"']);
    expect(said({ l: ["a", "b"] }, { l: ["b", "a"] })).toEqual(["the order of l changed"]);
    expect(said({ l: ["a"] }, { l: ["a", "a"] })).toEqual(['l: added "a"']);
  });

  it("pairs the items of a list by their id", () => {
    const a = {
      l: [
        { id: "x", n: 1 },
        { id: "y", n: 1 },
      ],
    };
    const b = {
      l: [
        { id: "y", n: 2 },
        { id: "z", n: 1 },
      ],
    };
    expect(said(a, b)).toEqual([
      "l[x] was removed",
      "l[y].n changed from 1 to 2",
      "l[z] was added",
    ]);
    expect(said(a, { l: [...a.l].reverse() })).toEqual(["the order of l changed"]);
  });

  it("pairs items without a name by place", () => {
    expect(said({ l: [{ n: 1 }, { n: 1 }] }, { l: [{ n: 1 }, { n: 3 }, { n: 4 }] })).toEqual([
      "l[2].n changed from 1 to 3",
      "l[3] was added",
    ]);
  });

  it("leaves out what is compared elsewhere, at the top only", () => {
    const c = compareParts(
      part({ version: "1", a: { version: 1 } }, ["version"]),
      part({ version: "2", a: { version: 2 } }, ["version"]),
      { numbers: "value" },
    );
    expect(c.map((x) => x.text)).toEqual(["a.version changed from 1 to 2"]);
  });

  it("says nothing of key order, and compares numbers as the source does", () => {
    const read = (t: string) => trackSource(t, JSON.parse(t) as object);
    expect(said({ a: 1, b: 2 }, { b: 2, a: 1 })).toEqual([]);
    const of = (numbers: "value" | "written", a: string, b: string) =>
      compareParts(part(read(a)), part(read(b)), { numbers }).map((c) => c.text);
    expect(of("value", '{"n":0.70}', '{"n":0.7}')).toEqual([]);
    expect(of("written", '{"n":0.70}', '{"n":0.7}')).toEqual(["n changed from 0.70 to 0.7"]);
    expect(of("value", '{"n":1}', '{"n":1.0}')).toEqual(["n changed from 1 to 1.0"]);
    expect(of("value", '{"n":9007199254740993}', '{"n":9007199254740992}')).toHaveLength(1);
    expect(of("written", '{"l":[0.70]}', '{"l":[0.7]}')).toHaveLength(1);
  });

  it("gives whole parts that came or went one line each", () => {
    const step = (id: string, does: string) => ({
      key: `step:${id}`,
      label: `Step ${id}`,
      step: id,
      value: { does },
      detail: does,
    });
    const c = compareParts([step("a", "x"), step("b", "y")], [step("a", "z"), step("c", "y")], {
      numbers: "value",
    });
    expect(c.map((x) => [x.kind, x.text, x.step])).toEqual([
      ["changed", 'Step a: does changed from "x" to "z"', "a"],
      ["removed", "Step b was removed (y)", "b"],
      ["added", "Step c was added (y)", "c"],
    ]);
  });
});
