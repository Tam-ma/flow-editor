import { desktopContract } from "@flow-editor/source-desktop";
import { pinnedCatalog } from "@flow-editor/source-lite";
import { describe, expect, it } from "vitest";
import { entriesOf, NO_STEP, searched } from "../src/actions/entries.ts";
import { levelWords } from "../src/actions/words.ts";
import { ACTIONS, catalogText, LEVELS } from "./actions-app.tsx";

const catalogOf = (...args: Parameters<typeof catalogText>) =>
  desktopContract([{ state: "present", name: "flow-catalog.v1.json", text: catalogText(...args) }])
    .catalog;
const entries = entriesOf(catalogOf());
const entry = (id: string) => entries.find((e) => e.id === id)!;

describe("an approval level in words", () => {
  it.each([
    [0, "Never asks"],
    [1, "Runs on its own when trusted"],
    [74, "Runs on its own when trusted"],
    [75, "Runs on its own when trusted"],
    [76, "Asks first, unless raised"],
    [100, "Asks first, unless raised"],
    [101, "Always asks"],
  ])("goes by the first name at or above it: %i", (level, name) => {
    expect(levelWords(level, LEVELS)?.name).toBe(name);
    expect(levelWords(level, [...LEVELS].reverse())?.name).toBe(name);
  });

  it("has what that name means with it", () => {
    expect(levelWords(60, LEVELS)?.about).toBe("Below that it asks first.");
  });

  it("is none when no name covers it, never the one below", () => {
    for (const levels of [undefined, []]) expect(levelWords(0, levels)).toBeUndefined();
    expect(levelWords(76, LEVELS.slice(0, 2))).toBeUndefined();
    expect(levelWords(101, LEVELS.slice(0, 3))).toBeUndefined();
  });

  it("keeps the number for the details, and says when there are no words", () => {
    const bare = entriesOf(catalogOf(ACTIONS, [])).find((e) => e.id === "sample.paper.count")!;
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
    expect(entriesOf(catalog)).toBe(entriesOf(catalog));
  });

  it("are Steps and Actions for Lite, with nothing said for it", () => {
    const lite = entriesOf(pinnedCatalog);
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
