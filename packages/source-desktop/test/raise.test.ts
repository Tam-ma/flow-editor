import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { type DesktopDoc, desktopCatalog, desktopVersions, removeStep } from "../src/index.ts";

const text = readFileSync(
  new URL("../fixtures/flows/sample.repos.list/1.0.0.json", import.meta.url),
  "utf8",
);
const shipped = JSON.parse(text) as DesktopDoc;
const raise = (doc: DesktopDoc, taken: string[] = []) =>
  desktopVersions.raise(doc, {
    files: [{ version: shipped.version, published: true, doc: shipped }],
    catalog: desktopCatalog,
    taken,
  });

describe("raising a Desktop flow's version", () => {
  it("takes the smallest bump the change needs", () => {
    expect(raise({ ...shipped, title: "Other words" })?.version).toBe("1.0.1");
    const step = shipped.stages[0]?.stage_id as string;
    const without = raise(removeStep(shipped, step));
    expect(without?.version).toBe("2.0.0");
    expect(without?.reasons.join()).toContain(step);
    expect(without?.doc.version).toBe("2.0.0");
    expect(shipped.version).toBe("1.0.0");
  });

  it("keeps a version that is enough, and never takes one that is there", () => {
    expect(raise({ ...shipped, title: "Other words", version: "1.1.0" })).toBeNull();
    expect(raise({ ...shipped, title: "x", version: "1.1.0" }, ["1.0.0", "1.1.0"])?.version).toBe(
      "1.1.1",
    );
    // A rollback: the same content again, as a new version.
    expect(raise(shipped)?.version).toBe("1.0.1");
  });
});
