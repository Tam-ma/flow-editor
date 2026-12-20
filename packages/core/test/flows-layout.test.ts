import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { flowsLayout } from "../src/index.ts";

/** The same cases as the app's host has: a layout one of them takes, the other takes too. */
const shared = JSON.parse(
  readFileSync(fileURLToPath(new URL("../fixtures/flows-layouts.json", import.meta.url)), "utf8"),
) as {
  cases: { name: string; json: unknown; folders?: Record<string, string> }[];
  refused_paths: string[];
};

describe("flows.json", () => {
  for (const c of shared.cases) {
    it(`${c.folders ? "is read" : "is refused"}: ${c.name}`, () => {
      const read = () => flowsLayout(JSON.stringify(c.json));
      if (c.folders) expect(Object.fromEntries(read())).toEqual(c.folders);
      else expect(read).toThrow(/flows\.json/);
    });
  }

  it("names only folders inside the checkout", () => {
    for (const path of shared.refused_paths) {
      const json = JSON.stringify({ layout_version: 1, sources: { lite: { path } } });
      expect(() => flowsLayout(json), JSON.stringify(path)).toThrow(/lite/);
    }
  });

  it("says where it is no JSON, and nothing of what is there", () => {
    expect(() => flowsLayout('{"layout_version": 1,\n PRIVATE }')).toThrow(/line 2/);
    expect(() => flowsLayout('{"layout_version": 1,\n PRIVATE }')).not.toThrow(/PRIV/);
  });
});
