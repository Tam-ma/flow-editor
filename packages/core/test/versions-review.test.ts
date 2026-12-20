/** What the review of the version history found, one test for each reproduction. */
import { describe, expect, it } from "vitest";
import {
  bumpFindings,
  callersOf,
  checkParams,
  diffVersions,
  earlierOf,
  historyOf,
  type KnownFlow,
  neededVersion,
  type ProductReleases,
  releaseMatrix,
  requiredEngine,
  resolveParams,
  rollback,
  updateRanges,
  type VersionFile,
  widen,
} from "../src/index.ts";
import { catalog, graph, node } from "./helpers.ts";
import { type ToyFlow, toy, toyVersions } from "./toy-source.ts";

const step = (id: string, does = "repos.report") => ({ id, does });
const file = (doc: ToyFlow, extra: Partial<VersionFile<ToyFlow>> = {}): VersionFile<ToyFlow> => ({
  version: doc.version,
  published: true,
  doc,
  ...extra,
});
const texts = (d: ReturnType<typeof diffVersions>) => d.changes.map((c) => c.text);

describe("a published version that is only on origin/main", () => {
  const away = file(toy("x", "2.0.0", [step("b")], { note: "Other" }), { away: true });
  const files = [
    file(toy("x", "1.0.0", [step("a")])),
    file(toy("x", "1.1.0", [step("a"), step("b")])),
    away,
  ];

  it("is in the history with its note and its bump, and says that it has no file here", () => {
    const [top, next] = historyOf(toyVersions, files, { catalog });
    expect(top).toMatchObject({ version: "2.0.0", away: true, note: "Other", needed: "major" });
    expect(next).not.toHaveProperty("away");
  });

  it("is what a rollback is measured from", () => {
    const made = rollback(toyVersions, files, { to: "1.0.0", catalog });
    expect(made).toMatchObject({ version: "3.0.0", bump: "major" });
  });
});

it("says when the checkout's file is not the published one", () => {
  const files = [file(toy("x", "1.0.0", [step("a")]), { differs: true })];
  expect(historyOf(toyVersions, files, { catalog })[0]).toMatchObject({ differs: true });
});

describe("an open text that is not saved", () => {
  const files = [
    file(toy("x", "1.0.0", [step("a")])),
    file(toy("x", "1.1.0", [step("a"), step("b")])),
  ];
  const draft = file(toy("x", "2.0.0", [step("b")]), { unsaved: true, published: false });

  it("has its version and its content counted by a rollback", () => {
    const made = rollback(toyVersions, [draft, ...files], { to: "1.0.0", catalog });
    expect(made.version).toBe("3.0.0");
  });

  it("is refused a second time", () => {
    const same = file({ ...(files[0]!.doc as ToyFlow), version: "2.0.0" }, { unsaved: true });
    expect(() => rollback(toyVersions, [same, ...files], { to: "1.0.0", catalog })).toThrow(
      "2.0.0, which is open and not saved, has that already",
    );
  });
});

describe("the version an edited text needs", () => {
  const v10 = file(toy("x", "1.0.0", [step("a"), step("b")]));
  const v11 = file(toy("x", "1.1.0", [step("a"), step("b"), step("c")]));
  const need = (doc: ToyFlow, files = [v10, v11], taken: string[] = []) =>
    neededVersion(toyVersions, doc, { files, catalog, taken });

  it("is more when the one it has is too small", () => {
    expect(need(toy("x", "1.1.2", [step("a")]))).toMatchObject({ version: "2.0.0", bump: "major" });
  });

  it("is the one it has when that is enough", () => {
    expect(need(toy("x", "2.0.0", [step("a")]))).toBeNull();
    expect(need(toy("x", "1.1.1", [step("a"), step("b"), step("c")], { title: "T" }))).toBeNull();
  });

  it("is above every published version, and none that is taken", () => {
    expect(
      need(toy("x", "1.0.1", [step("a"), step("b"), step("c")], { title: "T" }))?.version,
    ).toBe("1.1.1");
    expect(need(toy("x", "1.1.0", [step("a")]), [v10, v11], ["2.0.0"])?.version).toBe("2.0.1");
  });

  it("is after every version there is for one that becomes the next", () => {
    const draft = file(toy("x", "1.3.0", v11.doc?.steps), { published: false });
    const next = (doc: ToyFlow) =>
      neededVersion(toyVersions, doc, { files: [v10, v11, draft], catalog, next: true })?.version;
    expect(next(v10.doc!)).toBe("2.0.0");
    expect(next(v11.doc!)).toBe("1.3.1");
    expect(next(toy("x", "9.0.0", v11.doc?.steps))).toBe("1.3.1");
  });

  it("counts from an unpublished version before it as well", () => {
    const draft = file(toy("x", "1.2.0", [...(v11.doc?.steps ?? []), step("d")]), {
      published: false,
    });
    // Enough from 1.1.0, but step d went since 1.2.0.
    const now = toy("x", "1.3.0", [step("a"), step("b"), step("c"), step("e")]);
    expect(need(now, [v10, v11, draft])).toMatchObject({ version: "2.0.0", bump: "major" });
  });
});

describe("callers", () => {
  const flow = (id: string, files: VersionFile<ToyFlow>[]): KnownFlow<ToyFlow> => ({
    source: "desktop",
    folder: "local",
    id,
    versions: toyVersions,
    files,
  });
  const target = flow("one", [file(toy("one", "1.0.0"))]);
  const of = (...flows: KnownFlow<ToyFlow>[]) =>
    callersOf({ source: "desktop", folder: "local", id: "one" }, [target, ...flows]);

  it("include a newer version that is only on origin/main", () => {
    const by = flow("by", [
      file(toy("by", "1.0.0")),
      file(toy("by", "1.1.0", [], { uses: { one: "^1" } }), { away: true }),
    ]);
    expect(of(by).map((c) => [c.version, c.away])).toEqual([["1.1.0", true]]);
  });

  it("include what is open and not saved, in place of its file", () => {
    const uses = { uses: { one: "^1" } };
    const open = { unsaved: true, published: false } as const;
    const edited = flow("by", [file(toy("by", "1.0.0")), file(toy("by", "1.0.0", [], uses), open)]);
    expect(of(edited).map((c) => [c.version, c.unsaved])).toEqual([["1.0.0", true]]);
    const cut = flow("by", [file(toy("by", "1.0.0", [], uses)), file(toy("by", "1.0.0"), open)]);
    expect(of(cut)).toEqual([]);
    // An unsaved version of its own does not take the place of the newest one.
    const both = flow("by", [
      file(toy("by", "1.0.0", [], uses)),
      file(toy("by", "1.1.0", [], uses), open),
    ]);
    expect(of(both).map((c) => [c.version, c.unsaved ?? false])).toEqual([
      ["1.0.0", false],
      ["1.1.0", true],
    ]);
  });

  it("are found again when the calls have moved, or refused", () => {
    const by = flow("by", [file(toy("by", "1.0.0", [], { uses: { one: "^1.1", two: "^5.0" } }))]);
    const [call] = of(by);
    const now = (uses: Record<string, string>) =>
      updateRanges(flow("by", [file(toy("by", "1.0.0", [], { uses }))]), [call!], "2.0.0", {
        catalog,
      }).doc.uses;
    expect(now({ zero: "^3", two: "^5.0", one: "^1.1" })).toEqual({
      zero: "^3",
      two: "^5.0",
      one: "^2.0",
    });
    expect(() => now({ one: "^1.2" })).toThrow("by does not call one with ^1.1 any more");
    expect(() => now({ two: "^1.1" })).toThrow("by does not call one with ^1.1 any more");
  });

  it("pin a pre-release exactly", () => {
    expect(widen("^1.0.0", "2.0.0-rc.1")).toBe("=2.0.0-rc.1");
    expect(widen("~1.0", "2.0.0-rc.1")).toBe("=2.0.0-rc.1");
    expect(widen(undefined, "2.0.0-rc.1")).toBe("=2.0.0-rc.1");
    expect(widen("1.0.0", "2.0.0-rc.1")).toBe("2.0.0-rc.1");
  });
});

describe("the releases that run a version", () => {
  const product: ProductReleases = {
    product: "Sample",
    compare: (a, b) => {
      if (!/^\d/.test(a) || !/^\d/.test(b)) throw new Error("not a version");
      return a < b ? -1 : a > b ? 1 : 0;
    },
    releases: [
      { version: "0.1.0", has: { engine: "1", gateway: "0.1.0" } },
      { version: "0.2.0", has: { engine: "3", gateway: "0.2.0" } },
    ],
  };
  const of = (...needs: { name: string; least: string | null; doubt?: string }[]) => {
    const all = needs.map((n) => ({ declared: true, ...n }));
    const m = releaseMatrix([{ version: "1.0.0", needs: all }], product);
    return m.known && [m.rows[0]?.lowest, ...(m.rows[0]?.cells ?? [])];
  };

  it("are not known for a need that is not known", () => {
    const engine = { name: "engine", least: "1" };
    expect(of(engine, { name: "gateway", least: null })).toEqual([undefined, "unknown", "unknown"]);
    expect(of({ name: "engine", least: "3" }, { name: "gateway", least: null })).toEqual([
      undefined,
      "no",
      "unknown",
    ]);
  });

  it("are not known for a need that is in doubt, but for those that cannot be", () => {
    expect(of({ name: "engine", least: "2", doubt: "it says engine 1" })).toEqual([
      undefined,
      "no",
      "unknown",
    ]);
  });

  it("are not known for a need that cannot be compared", () => {
    expect(of({ name: "gateway", least: "soon" })).toEqual([undefined, "unknown", "unknown"]);
    expect(of({ name: "engine", least: "soon" })).toEqual([undefined, "unknown", "unknown"]);
  });
});

describe("a comparison", () => {
  const of = (a: ToyFlow, b: ToyFlow) => diffVersions(toyVersions, a, b, { catalog });

  it("finds nothing between a flow and itself, also when two steps have one id", () => {
    const twice = toy("x", "1.0.0", [
      { ...step("scan"), with: { a: 1, b: 2 } },
      { ...step("scan", "repos.find"), with: { c: 3 } },
    ]);
    expect(of(twice, structuredClone(twice))).toMatchObject({ changes: [], same: true });
  });

  it("says what changed in the second of two steps with one id", () => {
    const twice = (a: number) =>
      toy("x", "1.0.0", [step("scan"), { ...step("scan"), with: { a } }]);
    expect(texts(of(twice(1), twice(2)))).toEqual(["Step scan (2): a changed from 1 to 2"]);
  });

  it("does not say that a step moved to the place it had", () => {
    const all = ["plan", "share", "done"].map((id) => step(id));
    const said = texts(of(toy("x", "1.0.0", all), toy("x", "1.0.1", [...all].reverse())));
    const moved = said.filter((t) => t.includes("moved"));
    expect(moved).toContain("Step share moved: it came before done, and comes after it");
    expect(moved.join()).not.toMatch(/from place (\d+) to place \1/);
  });

  it("takes a file of several flows as it is against itself", () => {
    // The note of such a file is made of those of its flows that changed.
    const pack = {
      ...toyVersions,
      head: (d: ToyFlow, _c: unknown, _p?: string, before?: ToyFlow) => ({
        version: d.version,
        needs: [],
        ...(before?.version === d.version ? {} : { note: "one: Faster" }),
      }),
    };
    const doc = toy("p", "1.0.0", [step("a")]);
    expect(diffVersions(pack, doc, doc, { catalog })).toMatchObject({ stamps: [], same: true });
  });

  it("measures from the whole history before the older one, as the history does", () => {
    // A source that lets a flow go back to an earlier version with a patch.
    const back = {
      ...toyVersions,
      findings: (...args: Parameters<typeof toyVersions.findings>) => {
        const [, after, , , earlier = []] = args;
        return earlier.some((d) => toyVersions.content(d) === toyVersions.content(after))
          ? [{ bump: "patch" as const, reason: "rollback" }]
          : toyVersions.findings(...args);
      },
    };
    const files = [
      file(toy("x", "1.0.0", [step("a"), step("b")])),
      file(toy("x", "1.1.0", [step("a"), step("b"), step("c")])),
      file(toy("x", "1.1.1", [step("a"), step("b")])),
    ];
    const rows = historyOf(back, files, { catalog });
    expect(rows[0]).toMatchObject({ needed: "patch", reasons: ["rollback"] });
    const earlier = earlierOf<ToyFlow>(rows, rows[1]!);
    expect(earlier).toEqual([files[0]?.doc]);
    const d = diffVersions(back, files[1]!.doc!, files[2]!.doc!, { catalog, earlier });
    expect(d).toMatchObject({ bump: "patch", reasons: ["rollback"] });
  });
});

describe("a flow whose steps have versions of their own", () => {
  const part = {
    ...toyVersions,
    versionOf: (d: ToyFlow, id?: string) =>
      id === undefined ? d.version : (d.steps.find((x) => x.id === id)?.with?.v as string),
    head: (d: ToyFlow, _c: unknown, id?: string) => {
      const s = d.steps.find((x) => x.id === id);
      if (id === undefined) return { version: d.version, needs: [] };
      return s ? { version: String(s.with?.v), needs: [] } : null;
    },
    content: (d: ToyFlow, id?: string) =>
      JSON.stringify(id === undefined ? d.steps : d.steps.find((x) => x.id === id)?.with?.t),
    findings: (a: ToyFlow, b: ToyFlow, _c: unknown, id?: string) =>
      part.content(a, id) === part.content(b, id)
        ? []
        : [{ bump: "patch" as const, reason: "changed" }],
  };
  const pack = (version: string, v: string, t: string) =>
    file(toy("p", version, [{ id: "one", does: "x", with: { v, t } }]));

  it("shows two contents under one version as two, and the later one as wrong", () => {
    const files = [
      pack("1.0.0", "1.0.0", "A"),
      pack("1.1.0", "1.0.0", "B"),
      pack("1.2.0", "1.0.0", "A"),
    ];
    const rows = historyOf(part, files, { catalog, part: "one" });
    expect(rows.map((r) => [r.version, r.files, r.reused, r.needed, r.enough])).toEqual([
      ["1.0.0", ["1.1.0"], "1.0.0", "patch", false],
      ["1.0.0", ["1.0.0", "1.2.0"], undefined, undefined, undefined],
    ]);
  });

  it("counts both as earlier than the next one, in the history and in a comparison", () => {
    const files = [
      pack("1.0.0", "1.0.0", "A"),
      pack("1.1.0", "1.0.0", "B"),
      pack("1.2.0", "1.0.1", "C"),
    ];
    const rows = historyOf(part, files, { catalog, part: "one" });
    expect(earlierOf(rows, rows[0]!)).toEqual([files[0]?.doc, files[1]?.doc]);
    expect(earlierOf(rows, rows[1]!)).toEqual([files[0]?.doc]);
    // What is open comes after the version it is measured from.
    const open = { ...pack("1.1.1", "1.0.1", "D"), published: false, unsaved: true };
    const [first] = historyOf(part, [open, ...files], { catalog, part: "one" });
    expect(earlierOf([first!, ...rows], first!)).toEqual([files[0]?.doc, files[1]?.doc]);
  });

  it("goes back to the one that is meant", () => {
    const whole = {
      ...part,
      withPart: (_: ToyFlow, from: ToyFlow) => from,
      stamp: (doc: ToyFlow) => ({
        doc,
        version: "9.0.0",
        raised: [],
        bump: "major" as const,
        reasons: [],
      }),
    };
    const files = [
      pack("1.0.0", "1.0.0", "A"),
      pack("1.1.0", "1.0.0", "B"),
      pack("1.2.0", "1.0.1", "C"),
    ];
    const back = (file?: string) =>
      rollback(whole, files, { to: "1.0.0", part: "one", catalog, ...(file ? { file } : {}) }).doc;
    expect(back("1.0.0")).toBe(files[0]?.doc);
    expect(back()).toBe(files[1]?.doc);
  });

  it("keeps an open text that does not parse", () => {
    const open = { version: "1.1.0", published: false, doc: null, unsaved: true };
    const rows = historyOf(part, [pack("1.0.0", "1.0.0", "A"), open], { catalog, part: "one" });
    expect(rows.map((r) => [r.version, r.state, r.unsaved ?? false, r.before])).toEqual([
      ["1.1.0", "unreadable", true, "1.0.0"],
      ["1.0.0", "here", false, undefined],
    ]);
  });
});

describe("names that every object has", () => {
  const names = ["constructor", "toString", "__proto__", "hasOwnProperty"];

  it.each(names)("count as the ids of steps: %s", (id) => {
    const [a, b] = [graph([node("scan"), node(id)], []), graph([node("scan")], [])];
    const why = (x: typeof a, y: typeof a) =>
      bumpFindings(x, "a", y, "b", catalog).map((f) => f.bump);
    expect(why(a, b)).toEqual(["major"]);
    expect(why(b, a)).toEqual(["minor"]);
  });

  it.each(names)("count as the names of inputs and triggers: %s", (name) => {
    const params = (p: object) => graph([node("scan")], [], { params: { ...p } });
    const of = JSON.parse(`{ "${name}": {} }`);
    const why = (x: object, y: object) =>
      bumpFindings(params(x), "a", params(y), "b", catalog).map((f) => f.reason);
    expect(why({}, of)).toEqual([`required input ${name} was added`]);
    expect(why(of, {})).toEqual([`input ${name} was removed`]);
    const trigger = (rule: string) =>
      graph([node("scan")], [], {
        triggers: [name],
        triggerRules: JSON.parse(`{ "${name}": "${rule}" }`),
      });
    expect(
      bumpFindings(trigger("1"), "a", trigger("2"), "b", catalog).map((f) => f.reason),
    ).toEqual([`trigger ${name}'s rule changed`]);
  });

  it.each(names)("are told as fields that came and went: %s", (name) => {
    const uses = JSON.parse(`{ "${name}": "^1.0" }`) as Record<string, string>;
    const none = toy("x", "1.0.0", [step("a")], { uses: {} });
    const some = toy("x", "1.0.0", [step("a")], { uses });
    const of = (a: ToyFlow, b: ToyFlow) => texts(diffVersions(toyVersions, a, b, { catalog }));
    expect(of(none, some)).toEqual([`uses.${name} was added: "^1.0"`]);
    expect(of(some, none)).toEqual([`uses.${name} was removed (it was "^1.0")`]);
  });

  it.each(names)("are no parameters and no types of their own: %s", (name) => {
    const g = graph([node("scan", { params: { max_depth: { $param: name } } })], []);
    expect(resolveParams(g.nodes[0]?.params, g).missing).toEqual([name]);
    const typed = graph([node("scan")], [], { params: { a: { type: name, default: 1 } } });
    expect(checkParams(typed, catalog)).toEqual([]);
  });

  it.each(names)("are no features of an engine: %s", (id) => {
    const table = {
      ...catalog,
      engine: { baseline: 1, current: 2, features: { "kind:action": 1 } },
    };
    const g = graph([node("scan")], [], { features: [id] });
    expect(requiredEngine(g, table)).toEqual({ version: 1, because: ["kind:action"] });
  });
});
