// A limit problem of a Desktop flow says where, the field and its value, then the limit.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { LIMIT_SENTENCE, namesShown, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type DesktopDoc, desktopAdapter, desktopCatalog } from "../src/index.ts";

const listing = readFileSync(
  fileURLToPath(new URL("../fixtures/flows/sample.repos.list/1.0.0.json", import.meta.url)),
  "utf8",
);

describe("a Desktop limit problem", () => {
  it("is the place, the field and its value, then the limit, in the field's words", () => {
    const doc = JSON.parse(listing) as DesktopDoc;
    const params = (doc.stages[0] as unknown as { params: Record<string, unknown> }).params;
    params.max_depth = 9;
    params.max_entries = 60_000;
    const text = desktopAdapter.serialize(doc);
    const limits = validateText(desktopAdapter, text, { catalog: desktopCatalog }).issues.filter(
      (i) => i.code === "loosened-floor",
    );
    expect(limits.length).toBeGreaterThanOrEqual(2);
    for (const i of limits) {
      expect(i.message).toMatch(LIMIT_SENTENCE);
      expect(namesShown(i.message, doc)).toEqual([]);
    }
    expect(limits.map((i) => i.message)).toContain(
      "Step scan: Max depth is 9. The most the app allows is 6.",
    );
  });
});
