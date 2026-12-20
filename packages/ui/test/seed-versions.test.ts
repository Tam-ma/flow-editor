import {
  type ActionCatalog,
  historyOf,
  type SourceAdapter,
  type VersionFile,
  validateText,
} from "@flow-editor/core";
import { desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";
import { liteAdapter, pinnedCatalog } from "@flow-editor/source-lite";
import { describe, expect, it } from "vitest";
import { CRAFT, TIDY, versionsSeed } from "../fixtures/versions.ts";

// biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
type Adapter = SourceAdapter<any>;

const errorsIn = (adapter: Adapter, doc: object, catalog: ActionCatalog) =>
  validateText(adapter, JSON.stringify(doc), { catalog, engine: 2 }).issues.filter(
    (i) => i.severity === "error",
  );

const history = (adapter: Adapter, catalog: ActionCatalog, docs: object[], part?: string) => {
  const versions = adapter.versions!;
  const files = docs.map((d): VersionFile => {
    const { doc } = adapter.parse(JSON.stringify(d));
    return { version: versions.versionOf(doc) ?? "", published: true, doc };
  });
  return historyOf(versions, files, { catalog, ...(part ? { part } : {}) });
};

describe("the sample flows with a history", () => {
  it("are valid", () => {
    for (const doc of TIDY) expect(errorsIn(desktopAdapter, doc, desktopCatalog)).toEqual([]);
    for (const doc of CRAFT) {
      for (const part of [0, 1]) {
        expect(errorsIn(liteAdapter(part), doc, pinnedCatalog)).toEqual([]);
      }
    }
  });

  it("take just the bump each version needs", () => {
    const rows = [
      ...history(desktopAdapter, desktopCatalog, TIDY),
      ...history(liteAdapter(0), pinnedCatalog, CRAFT),
      ...history(liteAdapter(0), pinnedCatalog, CRAFT, "one-sheet"),
      ...history(liteAdapter(0), pinnedCatalog, CRAFT, "album"),
    ].filter((r) => r.before);
    expect(rows.map((r) => r.took)).toEqual(rows.map((r) => r.needed));
    expect(new Set(rows.map((r) => r.took))).toEqual(new Set(["major", "minor", "patch"]));
  });

  it("leave one version of each unpublished", () => {
    const { files, published } = versionsSeed();
    const drafts = Object.keys(files).filter((p) => !published.includes(p));
    expect(drafts.map((p) => p.split("/").slice(-2).join("/"))).toEqual([
      "sample.tidy/2.0.0.json",
      "craft-pack/1.1.1.json",
    ]);
  });
});
