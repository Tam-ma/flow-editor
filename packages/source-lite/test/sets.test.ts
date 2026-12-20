// The version rules over a whole set of pack files, as tamma-brain-flows checks its repository.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkPackSet,
  liteAdapter,
  liteCatalog,
  pinnedContract,
  type VersionFinding,
  validatePacks,
} from "../src/index.ts";
import { setCases } from "./agreement/set-cases.ts";
import { changed, packText, text } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);
const pinned = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../fixtures/agreement/tamma-sets.json", import.meta.url)),
    "utf8",
  ),
) as {
  commit: string;
  cases: Record<string, VersionFinding[]>;
  folder: Record<string, VersionFinding[] | { refused: string }>;
};
const parse = (t: string) => liteAdapter(0).parse(t).doc;

/** tamma-brain names a reused workflow version against whichever file it reads last. */
const comparable = (f: VersionFinding) =>
  f.code === "workflow-version-reused"
    ? `${f.code} ${f.workflow}`
    : `${f.code} ${f.pack} ${f.workflow ?? "-"}`;

describe("agreement with tamma-brain-flows versions on sets of packs", () => {
  it("has tamma-brain's answer for every case, from the pinned commit", () => {
    expect(pinned.commit).toBe(pinnedContract.commit);
    expect(Object.keys(pinned.cases)).toEqual(setCases.map((c) => c.name));
  });

  for (const c of setCases) {
    const theirs = () => (pinned.cases[c.name] ?? []).map(comparable).sort();
    const base = Object.values(c.base).map(parse);
    it(`${c.name}, given every file`, () => {
      const head = Object.values({ ...c.base, ...c.head }).map(parse);
      expect(checkPackSet(head, base, catalog).map(comparable).sort()).toEqual(theirs());
    });
    it(`${c.name}, given only the changed files`, () => {
      const head = Object.values(c.head).map(parse);
      const ours = checkPackSet(head, base, catalog).map(comparable).sort();
      // A copy next to the published file is only seen when both are given.
      expect(ours).toEqual(c.name === "two files with one version" ? [] : theirs());
    });
  }
});

describe("agreement with tamma-brain-flows versions --packs, on a flows folder", () => {
  for (const c of setCases) {
    it(c.name, () => {
      const theirs = pinned.folder[c.name];
      if (!Array.isArray(theirs)) {
        // A copy under another name is not where it belongs, which is the whole answer.
        expect(theirs?.refused).toContain("belongs in sample-pack/1.1.1.json");
        expect(c.name).toBe("two files with one version");
        return;
      }
      const files = { ...c.base, ...c.head };
      const ours = checkPackSet(
        Object.values(files).map(parse),
        Object.values(c.base).map(parse),
        catalog,
      );
      expect(ours.map(comparable).sort()).toEqual(theirs.map(comparable).sort());
    });
  }
});

describe("checking packs together", () => {
  it("puts each finding on the file it is about, at its place", () => {
    const other = text(
      changed("1.1.1", (p) => {
        p.pack_id = "other";
        p.workflows[0]!.title = "Other content";
      }),
    );
    const [a, b] = validatePacks([{ text: packText["1.1.1"] }, { text: other }], { catalog });
    expect(a).toEqual([]);
    expect(b?.map((i) => [i.code, i.pointer])).toEqual([["version-bump", "/workflows/0/version"]]);
    expect(b?.[0]?.message).toContain("workflow-version-reused");
    expect(b?.[0]?.line).toBeGreaterThan(1);
  });

  it("does not guess that a lone pack is new when nothing says what was published", () => {
    expect(validatePacks([{ text: packText["1.0.0"] }], { catalog })).toEqual([[]]);
    const known = validatePacks([{ text: packText["1.0.0"] }], { catalog }, { base: [] });
    expect(known[0]?.filter((i) => i.message.startsWith("range-missing"))).toHaveLength(3);
    expect(known[0]?.filter((i) => i.message.startsWith("changelog-missing"))).toHaveLength(5);
  });
});
