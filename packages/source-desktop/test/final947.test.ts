// #947's final format (head 319d1d797): what the Desktop loader refuses, the editor refuses.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { desktopAdapter, desktopCatalog } from "../src/index.ts";

const read = (p: string) =>
  readFileSync(fileURLToPath(new URL(`../fixtures/flows/${p}`, import.meta.url)), "utf8");
const discover = read("project.repos.discover/1.0.0.json");
const sample = read("project.review.sample/1.2.0.json");
const known = new Map([["project.repos.discover", ["1.0.0"]]]);

describe("the running engine", () => {
  it("is engine 1 by default, as Desktop runs today", () => {
    expect(desktopCatalog.engine?.current).toBe(1);
  });

  it("refuses a definition needing a newer engine first, with the loader's message only", () => {
    const { issues } = validateText(desktopAdapter, sample, { catalog: desktopCatalog });
    expect(issues.map((i) => [i.code, i.message])).toEqual([
      ["needs-newer-engine", "project.review.sample 1.2.0 needs engine >=2; this engine is 1"],
    ]);
    expect(issues[0]?.pointer).toBe("/requires/engine");
  });

  it("checks the definition in full against a chosen newer engine", () => {
    const { issues } = validateText(desktopAdapter, sample, {
      catalog: desktopCatalog,
      knownFlows: known,
      engine: 2,
    });
    expect(issues).toEqual([]);
  });

  it("refuses a missing or malformed requires by name", () => {
    for (const bad of [{}, { engine: ">= 1" }, { engine: "1" }, { engine: ">=01" }]) {
      const doc = JSON.parse(discover);
      doc.requires = bad;
      const codes = validateText(desktopAdapter, JSON.stringify(doc, null, 2), {
        catalog: desktopCatalog,
      }).issues.map((i) => i.code);
      expect(codes).toContain("schema");
    }
    const doc = JSON.parse(discover);
    delete doc.requires;
    const issues = validateText(desktopAdapter, JSON.stringify(doc, null, 2), {
      catalog: desktopCatalog,
    }).issues;
    expect(issues.map((i) => i.message).join(" ")).toContain("requires");
  });
});

describe("the file's path", () => {
  it("must name the definition's id and version", () => {
    const ok = validateText(desktopAdapter, discover, {
      catalog: desktopCatalog,
      file: "crates/tamma-workflows/flows/project.repos.discover/1.0.0.json",
    });
    expect(ok.issues).toEqual([]);
    const wrongVersion = validateText(desktopAdapter, discover, {
      catalog: desktopCatalog,
      file: "flows/project.repos.discover/1.0.1.json",
    });
    expect(wrongVersion.issues.map((i) => [i.code, i.pointer])).toEqual([
      ["path-mismatch", "/version"],
    ]);
    const wrongId = validateText(desktopAdapter, discover, {
      catalog: desktopCatalog,
      file: "flows\\project.other\\1.0.0.json",
    });
    expect(wrongId.issues.map((i) => [i.code, i.pointer])).toEqual([["path-mismatch", "/id"]]);
  });
});

describe("a file outside the layout", () => {
  it("is not held to its path", () => {
    const { issues } = validateText(desktopAdapter, discover, {
      catalog: desktopCatalog,
      file: "/tmp/import/edited.json",
    });
    expect(issues).toEqual([]);
  });
});

describe("review of PR #2", () => {
  const ctxAt = (file: string, extra = {}) => ({ catalog: desktopCatalog, file, ...extra });
  const layout = "crates/tamma-workflows/flows/project.repos.discover/1.0.0.json";

  it("never throws on odd ids or versions with a versioned path", () => {
    for (const field of ["id", "version"]) {
      const doc = JSON.parse(discover);
      doc[field] = { toString: 5 };
      expect(() => validateText(desktopAdapter, JSON.stringify(doc), ctxAt(layout))).not.toThrow();
    }
  });

  it("checks the version before the engine, as Desktop does", () => {
    for (const version of ["01.0.0", undefined]) {
      const doc = JSON.parse(discover);
      doc.version = version;
      doc.requires = { engine: ">=2" };
      const codes = validateText(desktopAdapter, JSON.stringify(doc), {
        catalog: desktopCatalog,
      }).issues.map((i) => i.code);
      expect(codes).not.toContain("needs-newer-engine");
      expect(codes).toContain("schema");
    }
  });

  it("holds a file inside flows/<id>/ to an exact <version>.json name", () => {
    const bad = validateText(
      desktopAdapter,
      discover,
      ctxAt("crates/tamma-workflows/flows/project.repos.discover/v1.0.0.json"),
    );
    expect(bad.issues.map((i) => i.code)).toEqual(["path-mismatch"]);
  });

  it("does not treat drive roots, shares or import folders as the layout", () => {
    for (const file of [
      "C:\\1.0.0.json",
      "\\\\host\\share\\1.0.0.json",
      "/tmp/import/1.0.0.json",
    ]) {
      expect(validateText(desktopAdapter, discover, ctxAt(file)).issues).toEqual([]);
    }
  });

  it("reports when no running engine is known instead of skipping silently", () => {
    const { engine: _e, ...noEngine } = desktopCatalog;
    const doc = JSON.parse(discover);
    doc.requires = { engine: ">=2" };
    const issues = validateText(desktopAdapter, JSON.stringify(doc), { catalog: noEngine }).issues;
    expect(issues.some((i) => i.code === "needs-newer-engine")).toBe(true);
  });

  it("follows Desktop's u32 bounds", () => {
    const big = JSON.parse(discover);
    big.requires = { engine: ">=99999999999" };
    const codes = validateText(desktopAdapter, JSON.stringify(big), {
      catalog: desktopCatalog,
    }).issues.map((i) => i.code);
    expect(codes).not.toContain("needs-newer-engine");
    const v = JSON.parse(discover);
    v.version = "4294967296.0.0";
    expect(
      validateText(desktopAdapter, JSON.stringify(v), { catalog: desktopCatalog }).issues.map(
        (i) => i.code,
      ),
    ).toContain("version-bump");
  });
});
