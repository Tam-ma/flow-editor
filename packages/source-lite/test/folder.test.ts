// A folder of packs outside tamma-brain, `<folder>/<pack id>/<version>.json`: the editor finds
// wrong what `tamma-brain-flows validate --packs` does.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { liteAdapter, liteCatalog, pinnedContract, validatePacks } from "../src/index.ts";
import { readPackFolder } from "../src/node.ts";
import { folderCases, makeFolder } from "./agreement/folder-cases.ts";
import { changed, packText, text } from "./helpers.ts";

type Theirs = { refused: string } | Record<string, { code: string; message: string }[]>;
const pinned = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../fixtures/agreement/tamma-folder.json", import.meta.url)),
    "utf8",
  ),
) as { commit: string; cases: Record<string, Theirs> };
const catalog = liteCatalog(pinnedContract);

function inTemp<T>(use: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "fe-folder-"));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("agreement with tamma-brain-flows validate --packs", () => {
  it("has tamma-brain's answer for every case, from the pinned commit", () => {
    expect(pinned.commit).toBe(pinnedContract.commit);
    expect(Object.keys(pinned.cases)).toEqual(folderCases.map((c) => c.name));
  });

  for (const c of folderCases) {
    // Windows makes links only for an administrator.
    it.skipIf(c.links && process.platform === "win32")(c.name, () =>
      inTemp((dir) => {
        makeFolder(dir, c);
        const theirs = pinned.cases[c.name]!;
        const { files, problems } = readPackFolder(dir);
        // Each by itself: the version rules are not what is compared here.
        const ours = Object.fromEntries(
          files.map(({ path, file }) => {
            const pack = { text: readFileSync(path, "utf8"), file };
            const [issues] = validatePacks([pack], { catalog });
            return [file, issues!.filter((x) => x.severity === "error")];
          }),
        );
        if (c.fileManager) {
          // tamma-brain skips these since #58, which is after the pinned commit.
          expect([typeof theirs.refused, problems]).toEqual(["string", []]);
          return;
        }
        if (typeof theirs.refused === "string") {
          // It names the first one, and the editor each.
          expect(problems.map((p) => `${p.file}: ${p.message}`).join("\n")).toContain(
            theirs.refused,
          );
          return;
        }
        expect(problems).toEqual([]);
        for (const { file } of files) {
          const said = (theirs as Record<string, { code: string; message: string }[]>)[file] ?? [];
          expect(ours[file]!.length > 0, file).toBe(said.length > 0);
          const paths = (code: string, all: { code: string; message: string }[]) =>
            all.filter((x) => x.code === code).map((x) => x.message.replace(/^path: /, ""));
          expect(paths("path-mismatch", ours[file]!)).toEqual(paths("path", said));
        }
      }),
    );
  }
});

describe("where a pack belongs", () => {
  const found = (body: string, file?: string) =>
    validatePacks([{ text: body, ...(file ? { file } : {}) }], { catalog })[0]!.filter(
      (i) => i.code === "path-mismatch",
    );

  it("is said at what is off, and only of a file in a flows folder", () => {
    expect(found(packText["1.1.1"], "sample-pack/1.1.1.json")).toEqual([]);
    const [version] = found(packText["1.1.1"], "sample-pack/1.2.0.json");
    expect(version).toMatchObject({ severity: "error", pointer: "/version" });
    expect(version!.line).toBeGreaterThan(1);
    const [id] = found(packText["1.1.1"], "flows\\elsewhere\\1.1.1.json");
    expect(id).toMatchObject({ pointer: "/pack_id" });
    expect(found(packText["1.1.1"])).toEqual([]);
  });

  it("is said once in the app, whichever playbook is shown", () => {
    const body = text(
      changed("1.1.1", (p) => {
        p.pack_id = "other";
      }),
    );
    for (const at of [0, 1]) {
      const all = liteAdapter(at, catalog).validateWhole!(body, {
        catalog,
        file: "flows/sample-pack/1.1.1.json",
      });
      expect(all.filter((i) => i.code === "path-mismatch")).toHaveLength(1);
    }
  });
});

it("holds the first version of a pack to the version rules, when nothing is published", () => {
  const body = text(changed("1.0.0", () => {}));
  const said = (published?: readonly unknown[]) =>
    liteAdapter(0, catalog).validateWhole!(body, {
      catalog,
      ...(published ? { published } : {}),
    }).map((i) => i.message);
  expect(said([]).join()).toContain("changelog-missing");
  // Nobody said so.
  expect(said().join()).not.toContain("changelog-missing");
});

describe("reading a folder of packs", () => {
  it("names everything that is out of place, not only the first", () =>
    inTemp((dir) => {
      const files = { "sample-pack/a.txt": "x", "sample-pack/b.txt": "x", "c.json": "{}" };
      makeFolder(dir, { name: "", files });
      const { files: packs, problems } = readPackFolder(dir);
      expect(packs.map((f) => f.file)).toEqual(["sample-pack/1.0.0.json"]);
      expect(problems.map((p) => p.file)).toEqual([
        "c.json",
        "sample-pack/a.txt",
        "sample-pack/b.txt",
      ]);
    }));

  it("is silent about what Finder and Explorer leave there, and nothing else", () =>
    inTemp((dir) => {
      const names = [".DS_Store", "._1.0.0.json", "Thumbs.db", "thumbs.DB", "desktop.ini"];
      const others = [".DS_Store.txt", "_1.0.0", "x.ini"];
      const all = [...names, ...others].map((n) => [`sample-pack/${n}`, "x"] as const);
      const folders = ["other-pack/Thumbs.db"];
      makeFolder(dir, { name: "", files: Object.fromEntries(all), folders });
      const { files, problems } = readPackFolder(dir);
      expect(files.map((f) => f.file)).toEqual(["sample-pack/1.0.0.json"]);
      expect(problems.map((p) => p.file)).toEqual([
        ...folders,
        ...others.map((n) => `sample-pack/${n}`),
      ]);
    }));

  it("refuses a folder that is not there, or is a file", () =>
    inTemp((dir) => {
      expect(() => readPackFolder(join(dir, "none"))).toThrow(/none/);
      writeFileSync(join(dir, "file"), "x");
      expect(() => readPackFolder(join(dir, "file"))).toThrow(/file/);
    }));

  it.skipIf(process.platform === "win32")("refuses a folder that is a link", () =>
    inTemp((dir) => {
      makeFolder(dir, { name: "", files: {}, links: { linked: "sample-pack" } });
      expect(() => readPackFolder(join(dir, "linked"))).toThrow(/is a link/);
    }),
  );
});
