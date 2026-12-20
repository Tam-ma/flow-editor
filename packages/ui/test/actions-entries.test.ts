import type { ActionCatalog } from "@flow-editor/core";
import { desktopContract } from "@flow-editor/source-desktop";
import { pinnedCatalog } from "@flow-editor/source-lite";
import { describe, expect, it } from "vitest";
import { entriesOf, NO_STEP, searched, unreadable } from "../src/actions/entries.ts";
import { BETWEEN, levelWords, SOMEWHERE } from "../src/actions/words.ts";
import { ACTIONS, catalogText, LEVELS } from "./actions-app.tsx";

const catalogOf = (...args: Parameters<typeof catalogText>) =>
  desktopContract([{ state: "present", name: "flow-catalog.v1.json", text: catalogText(...args) }])
    .catalog;
const desktop = (c: ActionCatalog) => entriesOf(c, "desktop");
const entries = desktop(catalogOf());
const entry = (id: string) => entries.find((e) => e.id === id)!;

describe("an approval level in words", () => {
  it.each([
    [0, "Never asks"],
    [1, SOMEWHERE],
    [60, SOMEWHERE],
    [75, "Runs on its own when trusted"],
    [80, SOMEWHERE],
    [100, "Asks first, unless raised"],
    [101, "Always asks"],
  ])("is the name of that very level, or else what is true between two: %i", (level, name) => {
    expect(levelWords(level, LEVELS)?.name).toBe(name);
    expect(levelWords(level, [...LEVELS].reverse())?.name).toBe(name);
  });

  it("never says that an action below 101 always asks, though no name is at 100", () => {
    const levels = LEVELS.filter((l) => l.level !== 100);
    for (const level of [80, 100]) {
      expect(levelWords(level, levels)).toEqual({ name: SOMEWHERE, about: BETWEEN });
    }
    expect(levelWords(101, levels)?.name).toBe("Always asks");
  });

  it("has what a name means with it only at that level; between two, the rule", () => {
    expect(levelWords(75, LEVELS)?.about).toBe("Below that it asks first.");
    for (const level of [60, 80]) expect(levelWords(level, LEVELS)?.about).toBe(BETWEEN);
    expect(SOMEWHERE).toBe("Runs on its own if your automation level is high enough");
    expect(BETWEEN).toBe(
      "Tamma does it on its own if your automation level is at least the action's; otherwise it asks you first.",
    );
  });

  it("takes a level whose name is empty for one without a name", () => {
    const levels = [{ level: 75, title: " " }, ...LEVELS.slice(2)];
    expect(levelWords(75, levels)?.name).toBe(SOMEWHERE);
    expect(levelWords(101, [{ level: 101, title: "" }])).toBeUndefined();
  });

  it("is none when no name covers it, never the one below", () => {
    for (const levels of [undefined, []]) expect(levelWords(0, levels)).toBeUndefined();
    expect(levelWords(76, LEVELS.slice(0, 2))).toBeUndefined();
    expect(levelWords(101, LEVELS.slice(0, 3))).toBeUndefined();
    // Above 100 nothing runs on its own, so what is true between two names is not true there.
    expect(levelWords(101, [{ level: 102, title: "Later" }])).toBeUndefined();
  });

  it("keeps the number for the details, and says when there are no words", () => {
    const bare = desktop(catalogOf(ACTIONS, [])).find((e) => e.id === "sample.paper.count")!;
    expect(bare.level).toBeUndefined();
    expect(bare.unnamedLevel).toBe(true);
    expect(bare.details).toContainEqual(["Approval", "Runs on its own from automation level 60"]);
    expect(entry("sample.paper.order").details).toContainEqual([
      "Approval",
      "Never runs on its own (level 101)",
    ]);
    expect(entry("sample.paper.count").unnamedLevel).toBeUndefined();
    // No level at all is another thing: the source does not give one.
    expect(entry("sample.beds.dig").unnamedLevel).toBeUndefined();
    expect(entry("sample.beds.dig").missing).toContain("approval level");
  });
});

describe("the entries of a catalog", () => {
  it("say nothing of the inputs, outcomes and limits of what no flow can call", () => {
    const order = entry("sample.paper.order");
    expect(order).toMatchObject({ use: "none", why: "Only a person can spend money", limits: [] });
    expect(order.inputs).toBeUndefined();
    expect(order.outcomes).toBeUndefined();
    expect(order.missing.join()).not.toMatch(/input|outcome/);
    expect(entry("sample.beds.dig").why).toBe(NO_STEP);
  });

  it("are made once for a catalog", () => {
    const catalog = catalogOf();
    expect(desktop(catalog)).toBe(desktop(catalog));
  });

  it.each(["lite", "brain"])("go by the source, whatever else its catalog has: %s", (field) => {
    const odd = { ...catalogOf(), [field]: {} } as ActionCatalog;
    expect(desktop(odd).map((e) => e.id)).toEqual(entries.map((e) => e.id));
  });

  it("are none, with the reason, for a catalog that cannot be read", () => {
    const broken = { ...catalogOf(), actions: [null] } as unknown as ActionCatalog;
    expect(desktop(broken)).toEqual([]);
    expect(unreadable(broken, "desktop")).toBeTruthy();
    expect(unreadable(catalogOf(), "desktop")).toBeUndefined();
  });

  it("show the tightest of two limits on one thing, and each once", () => {
    const { id } = ACTIONS[0] as { id: string };
    const floors = [
      { param: "most", max: 50 },
      { param: "most", min: 2, max: 10 },
      { param: "calls", max: 9 },
      { param: "calls", max: 3 },
    ];
    const tight = desktop(catalogOf([{ ...ACTIONS[0], floors }])).find((e) => e.id === id)!;
    expect(tight.inputs?.find((i) => i.name === "most")?.limit).toBe("2 to 10");
    expect(tight.limits).toEqual([{ name: "calls", text: "at most 3" }]);
  });

  it("are Steps and Actions for Lite, with nothing said for it", () => {
    const lite = entriesOf(pinnedCatalog, "lite");
    expect([...new Set(lite.map((e) => e.group?.title))]).toEqual(["Steps", "Actions"]);
    expect(lite.every((e) => e.missing.includes("approval level"))).toBe(true);
    const step = lite.find((e) => e.use === "step")!;
    expect(step.effect).toBeUndefined();
    expect(step.missing).toContain("whether it changes things");
  });
});

describe("a search", () => {
  const found = (words: string) => searched(entries, words).map((e) => e.id);

  it.each([
    ["the title", "FOLD A", ["sample.paper.fold"]],
    ["the description", "long hose", ["sample.beds.water"]],
    ["the id", "paper.ord", ["sample.paper.order"]],
    ["the group", "garden", ["sample.beds.water", "sample.beds.dig"]],
    ["words from several of them", "sheet shop", ["sample.paper.count", "sample.paper.fold"]],
    ["spaces alone", "  ", entries.map((e) => e.id)],
    ["what is nowhere", "submarine", []],
  ])("goes by %s", (_what, words, ids) => {
    expect(found(words)).toEqual(ids);
  });
});
