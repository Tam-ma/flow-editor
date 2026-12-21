import { readFileSync } from "node:fs";
import {
  adoptSource,
  callersOf,
  diffVersions,
  historyOf,
  type KnownFlow,
  releaseMatrix,
  rollback,
  updateRanges,
  type VersionFile,
  validateText,
} from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  addStep,
  desktopCatalog as catalog,
  type DesktopDoc,
  desktopAdapter,
  moveStep,
  type Stage,
} from "../src/index.ts";

const versions = desktopAdapter.versions!;
const read = (path: string) =>
  desktopAdapter.parse(
    readFileSync(new URL(`../fixtures/flows/${path}.json`, import.meta.url), "utf8"),
  ).doc as DesktopDoc;
const list = read("sample.repos.list/1.0.0");
const review = read("sample.review/1.2.0");

const report: Stage = { kind: "action", stage_id: "again", action: "repos.report", params: {} };
const v11: DesktopDoc = {
  ...addStep(list, report, "share"),
  version: "1.1.0",
  changelog: "Reports twice.",
};

const v20: DesktopDoc = {
  ...v11,
  version: "2.0.0",
  changelog: "Stops noting.",
  stages: v11.stages.filter((s) => s.stage_id !== "note"),
};
const file = (doc: DesktopDoc, published = true): VersionFile<DesktopDoc> => ({
  version: doc.version,
  published,
  doc,
});
const files = [file(list), file(v11), file(v20, false)];

describe("the versions of a Desktop flow", () => {
  it("have a history with notes, engines and reasons", () => {
    const h = historyOf(versions, files, { catalog });
    expect(h.map((r) => [r.version, r.note, r.took, r.needed])).toEqual([
      ["2.0.0", "Stops noting.", "major", "major"],
      ["1.1.0", "Reports twice.", "minor", "minor"],
      ["1.0.0", undefined, undefined, undefined],
    ]);
    expect(h[0]?.reasons).toEqual(["step note was removed or renamed"]);
    expect(h[0]?.needs).toEqual([{ name: "engine", least: "1", declared: true }]);
  });

  it("need the baseline engine when they declare none", () => {
    const { requires: _, ...bare } = list;
    expect(versions.head(bare as DesktopDoc, catalog)?.needs).toEqual([
      { name: "engine", least: "1", declared: false },
    ]);
  });

  it("are compared in words", () => {
    const deeper = structuredClone(list);
    (deeper.stages[0]!.params as Record<string, unknown>).max_depth = 3;
    deeper.triggers["project-opened"]!.skip_if_completed_within_secs = 90;
    const d = diffVersions(versions, list, deeper, { catalog });
    expect(d.changes.map((c) => [c.breaks, c.text])).toEqual([
      [true, "triggers.project-opened.skip_if_completed_within_secs changed from 60 to 90"],
      [false, "Step scan: max_depth changed from 1 to 3"],
    ]);
    expect(d.changes[0]?.why).toEqual(["trigger project-opened's rule changed"]);
  });

  it("show the routes of every kind of step, and a step that moved", () => {
    const other = structuredClone(review);
    const step = (id: string) => other.stages.find((s) => s.stage_id === id)!;
    step("any").else = "approved";
    step("any").cases = [{ when: "steps.scan.output.count > 1", goto: "listing" }];
    step("listing").range = "^2";
    step("ask").question = "Keep them?";
    const d = diffVersions(versions, review, other, { catalog });
    expect(d.changes.map((c) => c.text)).toEqual([
      'Step listing: range changed from "^1" to "^2"',
      'Step ask: question changed from "Keep these repositories?" to "Keep them?"',
      "Step any, when steps.scan.output.count > 1: the condition changed (it was steps.scan.output.count > 0)",
      "Step any, else: goes to approved (it went to rejected)",
    ]);
    const moved = diffVersions(versions, list, moveStep(list, "share", 0), { catalog });
    expect(moved.changes.map((c) => c.text)).toContain("Step share moved from place 3 to place 1");
  });

  it("go back as a new version", () => {
    const r = rollback(versions, files, { to: "1.0.0", catalog });
    expect(r).toMatchObject({ version: "3.0.0", bump: "major" });
    // A format-1 flow has no place for a note: the schema refuses one.
    expect(versions.takesNote?.(list)).toBe(false);
    expect(r.doc).toEqual({ ...list, version: "3.0.0" });
    const written = validateText(desktopAdapter, desktopAdapter.serialize(r.doc), { catalog });
    expect(written.issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("go back with a note in format 2, which has a place for it", () => {
    const { changelog: _c, ...first } = review;
    const next: DesktopDoc = { ...review, version: "1.2.1", title: "Another title" };
    const r = rollback(versions, [file(first as DesktopDoc), file(next)], { to: "1.2.0", catalog });
    expect(versions.takesNote?.(first as DesktopDoc)).toBe(true);
    expect(r.doc).toEqual({ ...first, version: "1.2.2", changelog: "Goes back to 1.2.0" });
    // The note is where a person looks for it, not after the steps.
    const keys = Object.keys(r.doc);
    expect(keys.indexOf("changelog")).toBeLessThan(keys.indexOf("stages"));
  });

  it("have callers, through their steps and through requires.flows", () => {
    const pins = {
      ...list,
      id: "sample.pins",
      requires: { engine: ">=1", flows: { "sample.repos.list": "^1.0" } },
    } as DesktopDoc;
    const known = (id: string, f: VersionFile<DesktopDoc>[], folder = "local"): KnownFlow => ({
      source: "desktop",
      folder,
      id,
      versions,
      files: f,
    });
    const all = [
      known("sample.repos.list", files, "shared"),
      known("sample.review", [file(review)]),
      known("sample.pins", [file(pins)]),
    ];
    const callers = callersOf(
      { source: "desktop", folder: "shared", id: "sample.repos.list" },
      all,
    );
    expect(callers.map((c) => [c.id, c.step, c.range, c.gets])).toEqual([
      ["sample.pins", undefined, "^1.0", "1.1.0"],
      ["sample.review", "listing", "^1", "1.1.0"],
    ]);
    const a = updateRanges(all[1]!, callers.slice(1), "2.0.0", { catalog });
    expect(a.version).toBe("1.2.1");
    expect((a.doc as DesktopDoc).stages.find((s) => s.stage_id === "listing")?.range).toBe("^2");
    const b = updateRanges(all[2]!, callers.slice(0, 1), "2.0.0", { catalog });
    expect((b.doc as DesktopDoc).requires).toEqual({
      engine: ">=1",
      flows: { "sample.repos.list": "^2.0" },
    });
  });

  it("have no known releases: Desktop says nothing of its own", () => {
    const rows = historyOf(versions, files, { catalog });
    const product = versions.releases?.(catalog) ?? null;
    expect(releaseMatrix(rows, product)).toEqual({ known: false });
  });

  describe("keep the text of what nobody changed", () => {
    // A value JavaScript would round, another way to write a character, and a list on one line.
    const text = readFileSync(
      new URL("../fixtures/flows/sample.repos.list/1.0.0.json", import.meta.url),
      "utf8",
    )
      .replace(/"title": "[^"]*"/, '"title": "Caf\\u00e9"')
      // Where Desktop takes it: no floor holds it.
      .replace(
        '"skip_if_completed_within_secs": 60',
        '"skip_if_completed_within_secs": 9007199254740993',
      );
    const odd = desktopAdapter.parse(text).doc as DesktopDoc;

    it("in a rollback", () => {
      const newer = { ...odd, version: "1.1.0", title: "Other" };
      const r = rollback(versions, [file(odd), file(newer)], { to: "1.0.0", catalog });
      expect(desktopAdapter.serialize(r.doc)).toBe(
        text.replace('"version": "1.0.0"', '"version": "1.1.1"'),
      );
    });

    it("in a new version with another range", () => {
      const pins = text.replace(
        '"engine": ">=1"',
        '"engine": ">=1",\n    "flows": { "sample.one": "^1.0" }',
      );
      const doc = desktopAdapter.parse(pins).doc as DesktopDoc;
      const [call] = versions.calls(doc);
      const known = { source: "desktop", folder: null, id: odd.id, versions, files: [file(doc)] };
      const r = updateRanges<DesktopDoc>(known as KnownFlow<DesktopDoc>, [call!], "2.0.0", {
        catalog,
      });
      expect(desktopAdapter.serialize(r.doc)).toBe(
        pins.replace("^1.0", "^2.0").replace('"version": "1.0.0"', `"version": "${r.version}"`),
      );
    });

    it("in a version that was raised", () => {
      const now = { ...odd, title: "Other" };
      adoptSource(now, odd);
      const r = versions.raise(now, { files: [file(odd)], catalog });
      expect(r).toMatchObject({ version: "1.0.1", bump: "patch" });
      expect(desktopAdapter.serialize(r!.doc)).toContain("9007199254740993");
    });
  });

  it("change a range only where the call still is", () => {
    const listing = versions.calls(review).find((c) => c.range === "^1")!;
    expect(() => versions.withRange(list, listing, "^2")).toThrow("does not call");
    const other = structuredClone(review);
    other.stages.unshift({ kind: "call", stage_id: "new", flow: "sample.other", range: "^5.0" });
    expect(() => versions.withRange(other, listing, "^2")).toThrow("does not call");
  });

  it("call a flow with the name of something every object has", () => {
    const own = {
      ...review,
      requires: { engine: ">=2" },
      stages: [{ kind: "call", stage_id: "a", flow: "constructor" }],
    } as unknown as DesktopDoc;
    expect(versions.calls(own)).toEqual([
      { flow: "constructor", step: "a", place: ["stages", 0, "range"] },
    ]);
  });

  describe("need what is sure only when they say it right", () => {
    const needs = (engine?: string) => {
      const doc = { ...review, requires: { engine } } as DesktopDoc;
      if (engine === undefined) delete (doc as { requires?: unknown }).requires;
      return versions.head(doc, catalog)?.needs;
    };

    it("and not when they say too little", () => {
      expect(needs(">=1")).toEqual([
        {
          name: "engine",
          least: "2",
          declared: true,
          doubt: expect.stringContaining("It says engine 1, but what it uses needs engine 2"),
        },
      ]);
      expect(needs()?.[0]?.doubt).toContain("It does not say that it needs engine 2");
    });

    it("and not when a step runs what no flow can call, with the reason", () => {
      const other = {
        id: "repos.find",
        title: "Look",
        callable: false as const,
        not_callable_reason: "It needs a person.",
      };
      const actions = catalog.actions.filter((a) => a.id !== other.id);
      const doc = { ...review, requires: { engine: ">=2" } } as DesktopDoc;
      const doubt = (c: object) => versions.head(doc, { ...catalog, ...c })?.needs[0]?.doubt;
      expect(doubt({ actions, notCallable: [other] })).toContain(
        "repos.find, which a flow cannot call: It needs a person.",
      );
      expect(doubt({ actions })).toContain("repos.find, which is not in the list of actions");
    });

    it("and not when what they say cannot be read", () => {
      expect(needs("soon")?.[0]).toMatchObject({
        least: "2",
        doubt: 'The engine it asks for is written "soon", which cannot be read',
      });
      expect(needs(">=2")).toEqual([{ name: "engine", least: "2", declared: true }]);
    });
  });
});
