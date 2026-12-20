import { describe, expect, it } from "vitest";
import { rollback, type VersionFile } from "../src/index.ts";
import { catalog } from "./helpers.ts";
import { type ToyFlow, toy, toyVersions } from "./toy-source.ts";

const step = (id: string) => ({ id, does: "repos.report" });
const file = (doc: ToyFlow, published = true): VersionFile<ToyFlow> => ({
  version: doc.version,
  published,
  doc,
});
const v1 = file(toy("x", "1.0.0", [step("a")], { note: "First" }));
const v2 = file(toy("x", "1.1.0", [step("a"), step("b")], { note: "More" }));
const v3 = file(toy("x", "1.2.0", [step("a"), step("b"), step("c")]), false);

const back = (to: string, files: VersionFile<ToyFlow>[], extra = {}) =>
  rollback(toyVersions, files, { to, catalog, ...extra });

describe("going back to an earlier version", () => {
  it("makes a new version with the old content and the bump that takes", () => {
    const r = back("1.0.0", [v1, v2]);
    expect(r).toMatchObject({ version: "2.0.0", bump: "major" });
    expect(r.doc.steps).toEqual(v1.doc?.steps);
    expect(r.doc.note).toBe("Goes back to 1.0.0");
    expect(r.reasons).toEqual(["step b was removed or renamed"]);
    // The old one is as it was.
    expect(v1.doc?.version).toBe("1.0.0");
  });

  it("takes the note the person wrote", () => {
    expect(back("1.0.0", [v1, v2], { note: "b was wrong" }).doc.note).toBe("b was wrong");
  });

  it("is above every version there is, saved, open or only on origin/main", () => {
    expect(back("1.0.0", [v1, v2], { taken: ["2.0.0", "2.4.1"] }).version).toBe("2.4.2");
  });

  it("measures from the newest published version and from a newer draft", () => {
    // From the published 1.1.0 it takes a major; from the draft too, and above both.
    expect(back("1.0.0", [v1, v2, v3]).version).toBe("2.0.0");
    // Back to what is published, over a draft that only added something.
    const r = back("1.1.0", [v1, v2, v3]);
    expect(r).toMatchObject({ version: "2.0.0", bump: "major" });
  });

  it("refuses what would change nothing, and what is not there", () => {
    expect(() => back("1.1.0", [v1, v2])).toThrow("1.1.0 is what the newest version has already");
    expect(() => back("9.0.0", [v1, v2])).toThrow("there is no version 9.0.0 here");
    expect(() => back("1.0.5", [v1, { version: "1.0.5", published: true, doc: null }])).toThrow(
      "1.0.5 cannot be read",
    );
  });
});
