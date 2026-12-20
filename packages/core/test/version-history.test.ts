import { describe, expect, it } from "vitest";
import { historyOf, type VersionFile } from "../src/index.ts";
import { catalog } from "./helpers.ts";
import { type ToyFlow, toy, toyVersions } from "./toy-source.ts";

const step = (id: string, does = "repos.report") => ({ id, does });
const file = (doc: ToyFlow, published: boolean | null = true): VersionFile<ToyFlow> => ({
  version: doc.version,
  published,
  doc,
});
const files = [
  file(toy("x", "1.0.0", [step("a")], { note: "First" })),
  file(toy("x", "1.1.0", [step("a"), step("b")], { note: "More", engine: 2 })),
  file(toy("x", "3.0.0", [step("a"), step("b")], { title: "T" }), false),
];
const history = (f: readonly VersionFile<ToyFlow>[], ahead: string[] = []) =>
  historyOf(toyVersions, f, { catalog, ahead });

describe("the history of a flow", () => {
  it("has every version, newest first, with its note and what it needs", () => {
    const h = history(files);
    expect(h.map((r) => r.version)).toEqual(["3.0.0", "1.1.0", "1.0.0"]);
    expect(h.map((r) => r.published)).toEqual([false, true, true]);
    expect(h[1]).toMatchObject({ note: "More", needs: [{ name: "engine", least: "2" }] });
    expect(h[0]?.note).toBeUndefined();
  });

  it("gives the bump from the version before, and why", () => {
    const [draft, second, first] = history(files);
    expect(second).toMatchObject({ before: "1.0.0", took: "minor", needed: "minor" });
    expect(second?.reasons).toEqual(["step b was added"]);
    // More than it needed, which is fine.
    expect(draft).toMatchObject({ before: "1.1.0", took: "major", needed: "patch", enough: true });
    expect(first).not.toHaveProperty("before");
  });

  it("says when a bump was too small", () => {
    const h = history([files[0]!, file(toy("x", "1.0.1", []))]);
    expect(h[0]).toMatchObject({ took: "patch", needed: "major", enough: false });
  });

  it("keeps a version that cannot be read, and measures nothing from it", () => {
    const h = history([files[0]!, { version: "1.0.5", published: true, doc: null }, files[1]!]);
    expect(h.map((r) => [r.version, r.state])).toEqual([
      ["1.1.0", "here"],
      ["1.0.5", "unreadable"],
      ["1.0.0", "here"],
    ]);
    expect(h[0]).toMatchObject({ before: "1.0.5" });
    expect(h[0]).not.toHaveProperty("needed");
  });

  it("lists a published version the checkout does not have", () => {
    const h = history(files.slice(0, 2), ["1.2.0"]);
    expect(h[0]).toMatchObject({ version: "1.2.0", published: true, state: "missing" });
  });

  it("puts the open text on top, as what it would be", () => {
    const open = file(toy("x", "1.1.0", [step("b")]), null);
    const h = history([...files.slice(0, 2), { ...open, unsaved: true }]);
    expect(h[0]).toMatchObject({ version: "1.1.0", unsaved: true, before: "1.0.0" });
    expect(h).toHaveLength(3);
  });
});

describe("the history of a flow inside a file", () => {
  // A file with several flows: here the part is a step, which has its own version.
  const part = {
    ...toyVersions,
    head: (d: ToyFlow, _c: unknown, id?: string) => {
      const s = d.steps.find((x) => x.id === id);
      return id === undefined
        ? { version: d.version, needs: [] }
        : s
          ? { version: String(s.with?.v), needs: [] }
          : null;
    },
    findings: () => [{ bump: "patch" as const, reason: "changed" }],
  };
  const pack = (version: string, v: Record<string, string>, published = true) =>
    file(
      toy(
        "p",
        version,
        Object.entries(v).map(([id, x]) => ({ id, does: "x", with: { v: x } })),
      ),
      published,
    );

  it("has each of its versions once, with the files that hold it", () => {
    const h = historyOf(
      part,
      [
        pack("1.0.0", { one: "1.0.0" }),
        pack("1.1.0", { one: "1.0.0", two: "1.0.0" }),
        pack("1.2.0", { one: "1.1.0", two: "1.0.0" }, false),
      ],
      { catalog, part: "one" },
    );
    expect(h.map((r) => [r.version, r.files, r.published])).toEqual([
      ["1.1.0", ["1.2.0"], false],
      ["1.0.0", ["1.0.0", "1.1.0"], true],
    ]);
    const two = historyOf(
      part,
      [pack("1.0.0", { one: "1.0.0" }), pack("1.1.0", { two: "1.0.0" }, false)],
      { catalog, part: "two" },
    );
    expect(two.map((r) => [r.version, r.files])).toEqual([["1.0.0", ["1.1.0"]]]);
  });
});
