import { describe, expect, it } from "vitest";
import { callersOf, type KnownFlow, leftBehind, updateRanges, widen } from "../src/index.ts";
import { catalog } from "./helpers.ts";
import { type ToyFlow, toy, toyVersions } from "./toy-source.ts";

const flow = (
  folder: string | null,
  id: string,
  versions: [string, Record<string, string>?][],
  source: KnownFlow["source"] = "desktop",
): KnownFlow<ToyFlow> => ({
  source,
  folder,
  id,
  versions: toyVersions,
  files: versions.map(([version, uses]) => ({
    version,
    published: true,
    doc: toy(id, version, [], uses ? { uses } : {}),
  })),
});

const check = flow("shared", "sample.check", [["1.0.0"], ["1.2.0"], ["2.0.0"]]);
const flows = [
  check,
  flow("local", "sample.build", [["1.0.0"], ["1.1.0", { "sample.check": "^1.0" }]]),
  flow("local", "sample.ship", [["1.0.0", { "sample.check": "^2" }]]),
  flow("brain", "sample-plan", [["3.0.0", { "sample.check": "~1.2.0" }]], "brain"),
  flow("local", "sample.alone", [["1.0.0"]]),
];
const callers = (target: KnownFlow<ToyFlow>, all = flows) =>
  callersOf({ source: target.source, folder: target.folder, id: target.id }, all);

describe("who calls a flow", () => {
  it("finds the callers of every source, with their range and what it gets them", () => {
    expect(callers(check).map((c) => [c.source, c.id, c.version, c.range, c.gets])).toEqual([
      ["brain", "sample-plan", "3.0.0", "~1.2.0", "1.2.0"],
      ["desktop", "sample.build", "1.1.0", "^1.0", "1.2.0"],
      ["desktop", "sample.ship", "1.0.0", "^2", "2.0.0"],
    ]);
  });

  it("looks at the newest version of a caller only", () => {
    const now = [check, flow("local", "a", [["1.0.0", { "sample.check": "^1" }], ["1.1.0"]])];
    expect(callers(check, now)).toEqual([]);
  });

  it("reads an id as a flow of the same tier first, then as a shared one", () => {
    const own = flow("brain", "both", [["1.0.0"]], "brain");
    const shared = flow("shared", "both", [["1.0.0"]]);
    const brain = flow("brain", "b", [["1.0.0", { both: "^1.0.0" }]], "brain");
    const local = flow("local", "l", [["1.0.0", { both: "^1" }]]);
    const all = [own, shared, brain, local];
    expect(callers(own, all).map((c) => c.id)).toEqual(["b"]);
    expect(callers(shared, all).map((c) => c.id)).toEqual(["l"]);
  });

  it("reads a flow in a source's old folder as that source's own tier", () => {
    const own = flow(null, "one", [["1.0.0"]]);
    const by = flow(null, "two", [["1.0.0", { one: "^1" }]]);
    expect(callers(own, [own, by]).map((c) => c.id)).toEqual(["two"]);
  });

  it("keeps a call with a range that nothing is in, or that has none", () => {
    const all = [
      check,
      flow("local", "far", [["1.0.0", { "sample.check": "^7" }]]),
      flow("local", "bad", [["1.0.0", { "sample.check": "seven" }]]),
    ];
    expect(callers(check, all).map((c) => [c.id, c.gets])).toEqual([
      ["bad", null],
      ["far", null],
    ]);
  });

  it("tells which callers a version leaves behind", () => {
    const behind = (v: string) =>
      callers(check)
        .filter((c) => leftBehind(c, v))
        .map((c) => c.id);
    expect(behind("2.0.0")).toEqual(["sample-plan", "sample.build"]);
    expect(behind("1.3.0")).toEqual(["sample-plan", "sample.ship"]);
    expect(leftBehind({ ...callers(check)[0]!, range: undefined }, "9.0.0")).toBe(false);
  });
});

describe("a range that takes a new version", () => {
  it.each([
    ["^1", "2.0.0", "^2"],
    ["^1.2", "2.3.4", "^2.3"],
    ["^1.2.0", "2.0.0", "^2.0.0"],
    ["~1.2", "1.4.0", "~1.4"],
    ["1.2.0", "2.0.0", "2.0.0"],
    ["=1.2.0", "2.0.0", "=2.0.0"],
    [">=1 <2", "2.1.0", "^2.1.0"],
    [undefined, "2.1.0", "^2.1.0"],
    ["^0.1", "0.2.3", "^0.2"],
  ])("%s becomes, for %s, %s", (from, version, to) => {
    expect(widen(from, version)).toBe(to);
  });
});

describe("callers that follow a new version", () => {
  it("get their new range in a new version of their own", () => {
    const build = flows[1]!;
    const mine = callers(check).filter((c) => c.id === "sample.build");
    const r = updateRanges(build, mine, "2.0.0", { catalog });
    expect(r.doc.uses).toEqual({ "sample.check": "^2.0" });
    expect(r.version).toBe("1.1.1");
    expect(r.doc.note).toBe("Calls sample.check 2.0.0");
    expect(build.files.at(-1)?.doc?.uses).toEqual({ "sample.check": "^1.0" });
  });

  it("are refused when the newest version cannot be read", () => {
    const broken = { ...flows[1]!, files: [{ version: "1.0.0", published: true, doc: null }] };
    expect(() => updateRanges(broken, [], "2.0.0", { catalog })).toThrow("sample.build 1.0.0");
  });
});
