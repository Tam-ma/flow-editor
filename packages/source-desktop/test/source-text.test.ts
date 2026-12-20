// An edit changes only what it is about: what JavaScript cannot hold stays as it was written.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  type DesktopDoc,
  desktopAdapter,
  desktopCatalog,
  desktopEditor as ed,
  writeDoc,
} from "../src/index.ts";

const read = (p: string) =>
  readFileSync(fileURLToPath(new URL(`../fixtures/flows/${p}`, import.meta.url)), "utf8");

/** A flow with what `JSON.stringify` would rewrite: digits, decimals, escapes and spacing. */
const odd = read("sample.repos.list/1.0.0.json")
  .replace('"max_entries": 500', '"max_entries": 9007199254740993')
  .replace('"deadline_ms": 750', '"deadline_ms":   750.0')
  .replace("A made-up flow", "A made-up \\u00b7 flow")
  .replace(/"skip": \[[^\]]*\]/, '"skip": ["tmp", "cache"]');
const KEPT = ["9007199254740993", '"deadline_ms":   750.0', "\\u00b7", '["tmp", "cache"]'];

const parse = (text: string) => desktopAdapter.parse(text).doc as DesktopDoc;
const write = (doc: DesktopDoc) => desktopAdapter.serialize(doc);

describe("a definition with numbers and text JavaScript would change", () => {
  it("is written back as it was read", () => {
    for (const k of KEPT) expect(odd).toContain(k);
    expect(write(parse(odd))).toBe(odd);
  });

  it("keeps them through every edit of something else", () => {
    const doc = parse(odd);
    const step = { kind: "action", stage_id: "x", action: "repos.report", params: {} };
    const edits: Record<string, DesktopDoc> = {
      "set a parameter": ed.setStepField(doc, "scan", ["params", "max_depth"], 2),
      "set a title": ed.setField(doc, ["title"], "Another"),
      "add a step": ed.addStep(doc, step, "scan"),
      "remove a step": ed.removeStep(doc, "note"),
      "move a step": ed.moveStep(doc, "share", 0),
      "rename a step": ed.renameStep(doc, "scan", "look"),
      "move to format 2": ed.setField(doc, ["limits", "max_steps"], 10),
      "route a step": ed.connect(doc, "scan", "on:failed", "share"),
      duplicate: ed.duplicate(doc, "sample.copy"),
      "give the parameters back whole": ed.setStepField(doc, "scan", ["params"], {
        ...structuredClone((doc.stages[0] as unknown as { params: object }).params),
        max_depth: 2,
      }),
    };
    for (const [name, next] of Object.entries(edits)) {
      const text = write(next);
      expect(text, name).not.toBe(odd);
      for (const k of KEPT) expect(text, name).toContain(k);
      expect(JSON.parse(text), name).toEqual(JSON.parse(JSON.stringify(next)));
    }
    expect(write(doc)).toBe(odd);
  });

  it("changes one line for one parameter", () => {
    const text = write(ed.setStepField(parse(odd), "scan", ["params", "max_depth"], 2));
    expect(text).toBe(odd.replace('"max_depth": 1', '"max_depth": 2'));
  });

  it("puts the format first when an edit needs format 2", () => {
    const text = write(ed.setField(parse(odd), ["limits", "max_steps"], 10));
    expect(text.split("\n")[1]).toBe('  "format": 2,');
  });

  it("refuses a new number that cannot be written exactly", () => {
    expect(() => ed.setStepField(parse(odd), "scan", ["params", "max_depth"], 2 ** 53 + 2)).toThrow(
      /too large to write exactly/,
    );
  });
});

describe("two definitions that JavaScript reads alike", () => {
  it("are not the same definition", () => {
    const other = odd.replace("9007199254740993", "9007199254740992");
    expect(writeDoc(odd, parse(other))).toBe(other);
    expect(writeDoc(odd, parse(odd.replace("750.0", "750")))).not.toBe(odd);
    const { issues } = validateText(desktopAdapter, other, {
      catalog: desktopCatalog,
      shipped: odd,
    });
    expect(issues.map((i) => i.code)).toContain("version-bump");
  });
});
