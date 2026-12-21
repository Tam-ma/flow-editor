// The Desktop check of the command line: which contract it uses, and where files have to be.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { run } from "../src/run.ts";

const desktop = fileURLToPath(new URL("../../source-desktop/", import.meta.url));
const read = (path: string) => readFileSync(join(desktop, path), "utf8");
const listing = read("fixtures/flows/sample.repos.list/1.0.0.json");
const stub = JSON.parse(read("contract/action-catalog.stub.json"));
const FLOWS = "crates/tamma-workflows/flows";
const CATALOG = `${FLOWS}/flow-catalog.v1.json`;

function cli(argv: string[], cwd: string) {
  const out: string[] = [];
  const err: string[] = [];
  const code = run(argv, { out: (l) => out.push(l), err: (l) => err.push(l), cwd });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "fe-desktop-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

const full = (catalog: object, flow = listing) => ({
  [`${FLOWS}/shared-flow.schema.json`]: read("contract/shared-flow.schema.v1.json"),
  [CATALOG]: JSON.stringify(catalog),
  "flows/sample.repos.list/1.0.0.json": flow,
});
const FILE = "flows/sample.repos.list/1.0.0.json";
const codes = (out: string) =>
  JSON.parse(out).files.flatMap((f: { issues: { code: string }[] }) => f.issues.map((i) => i.code));

describe("validate --checkout <tamma-desktop>", () => {
  it("checks against the checkout's catalog, not the bundled copy", () => {
    const { actions, ...rest } = stub;
    const renamed = JSON.parse(JSON.stringify(actions).replaceAll('"repos.report"', '"repos.say"'));
    const dir = folder(full({ ...rest, definitionFormat: 1, actions: renamed }));
    const bundled = cli(["validate", "--json", FILE], dir);
    expect(codes(bundled.out)).toEqual([]);
    const own = cli(["validate", "--json", "--checkout", ".", FILE], dir);
    expect(own.code).toBe(1);
    expect(codes(own.out)).toEqual(["unknown-action"]);

    const uses = folder(
      full(
        { ...rest, definitionFormat: 1, actions: renamed },
        listing.replace('"repos.report"', '"repos.say"'),
      ),
    );
    expect(codes(cli(["validate", "--json", FILE], uses).out)).toEqual(["unknown-action"]);
    expect(cli(["validate", "--checkout", ".", FILE], uses).code).toBe(0);
  });

  it("says when the editor's own copies were used", () => {
    const dir = folder(full({ ...stub, definitionFormat: 1 }));
    const bundled = cli(["validate", FILE], dir);
    expect(bundled.out).toMatch(/bundled copies.*--checkout/);
    expect(JSON.parse(cli(["validate", "--json", FILE], dir).out).contract).toMatch(/bundled/);
    const own = cli(["validate", "--checkout", ".", FILE], dir);
    expect(own.out).not.toContain("bundled");
    expect(JSON.parse(cli(["validate", "--json", "--checkout", ".", FILE], dir).out)).toEqual({
      errors: 0,
      off: [],
      files: [{ file: join(...FILE.split("/")), flow: "sample.repos.list", issues: [] }],
    });
  });

  it("names the files a checkout does not have, and fails on one that cannot be used", () => {
    const { [CATALOG]: _, ...without } = full(stub);
    const r = cli(["validate", "--checkout", ".", FILE], folder(without));
    expect(r.out).toContain("Not in this checkout: flow-definition.v2.schema.json");
    expect(r.out).toContain("flow-catalog.v1.json");
    const broken = folder({ ...without, [CATALOG]: "{" });
    const b = cli(["validate", "--checkout", ".", FILE], broken);
    expect(b.code).toBe(1);
    expect(b.out).toContain(
      "[contract] Can't read flow-catalog.v1.json: line 1, column 2 isn't valid JSON. The editor's own copy is used.",
    );
  });

  it("refuses a folder that is no Desktop checkout, and the options of Lite", () => {
    const dir = folder({ [FILE]: listing });
    const r = cli(["validate", "--checkout", ".", FILE], dir);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/not a tamma-desktop checkout/);
    expect(cli(["validate", "--base", "HEAD", FILE], dir).code).toBe(2);
    expect(cli(["validate", "--flows-bin", "x", FILE], dir).code).toBe(2);
  });
});

describe("where a Desktop file has to be", () => {
  const paths = (out: string) =>
    JSON.parse(out).files.map((f: { issues: { code: string }[] }) =>
      f.issues.filter((i) => i.code === "path-mismatch"),
    );

  it("is checked in any folder of flows, whatever its name", () => {
    const dir = folder({
      "local/sample.repos.list/1.0.0.json": listing,
      "local/sample.other/1.0.0.json": listing,
      "local/sample.repos.list/2.0.0.json": listing,
      "local/sample.repos.list/draft.json": listing,
    });
    const r = cli(["validate", "--json", "local"], dir);
    expect(
      JSON.parse(r.out).files.map((f: { file: string }) => f.file.split(/[\\/]/).slice(1)),
    ).toEqual([
      ["sample.other", "1.0.0.json"],
      ["sample.repos.list", "1.0.0.json"],
      ["sample.repos.list", "2.0.0.json"],
      ["sample.repos.list", "draft.json"],
    ]);
    expect(paths(r.out).map((p: unknown[]) => p.length)).toEqual([1, 0, 1, 1]);
    expect(JSON.parse(r.out).off).toEqual(["sample.other", "sample.repos.list"]);
    // The folder of one flow, and one file of it, are the same place.
    expect(cli(["validate", "local/sample.other"], dir).out).toContain("[path-mismatch]");
    expect(cli(["validate", "local/sample.other/1.0.0.json"], dir).out).toContain(
      "[path-mismatch]",
    );
  });

  it("is not asked of a file on its own", () => {
    const dir = folder({ "mine.json": listing });
    expect(cli(["validate", "mine.json"], dir).code).toBe(0);
  });

  it("is asked of a file named like a version, whether or not the number fits", () => {
    const dir = folder({ "sample.repos.list/4294967296.0.0.json": listing });
    const r = cli(["validate", "sample.repos.list/4294967296.0.0.json"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("[path-mismatch]");
  });

  it("is asked of a flow's file that has a contract's name, which is no contract there", () => {
    const dir = folder({
      [`${FLOWS}/shared-flow.schema.json`]: read("contract/shared-flow.schema.v1.json"),
      [CATALOG]: JSON.stringify(stub),
      [`${FLOWS}/sample.repos.list/1.0.0.json`]: listing,
      [`${FLOWS}/sample.repos.list/catalog.json`]: listing,
    });
    const r = cli(["validate", "--json", FLOWS], dir);
    const files = JSON.parse(r.out).files.map((f: { file: string }) =>
      f.file.split(/[\\/]/).at(-1),
    );
    expect(files).toEqual(["1.0.0.json", "catalog.json"]);
    expect(paths(r.out).map((p: unknown[]) => p.length)).toEqual([0, 1]);
  });
});

describe("which flows Desktop turns off", () => {
  // Each with one fault alone, at the place its id and version name.
  it.each([
    ["a built-in id", "sample.core", "1.0.0", ["built-in-id"]],
    ["a version that is none", "sample.repos.list", "1.0", ["schema"]],
    [
      "a range that cannot be read",
      "sample.repos.list",
      "1.0.0",
      ["schema", "requires-flows"],
      (f: string) => {
        const doc = JSON.parse(f);
        doc.requires = { ...doc.requires, flows: { "sample.x": "^4294967296" } };
        return JSON.stringify(doc, null, 2);
      },
    ],
  ])("%s", (_what, id, version, found, change = (f: string) => f) => {
    const flow = change(
      listing
        .replaceAll("sample.repos.list", id)
        .replace('"version": "1.0.0"', `"version": "${version}"`),
    );
    const file = `flows/${id}/${version}.json`;
    const dir = folder({ ...full({ ...stub, built_in: ["sample.core"] }), [file]: flow });
    const r = cli(["validate", "--json", "--checkout", ".", file], dir);
    expect(codes(r.out)).toEqual(found);
    expect(JSON.parse(r.out).off).toEqual([id]);
  });

  it("is none of them when the flow has no such fault", () => {
    const dir = folder(full({ ...stub, built_in: ["sample.core"] }));
    const r = cli(["validate", "--json", "--checkout", ".", FILE], dir);
    expect(codes(r.out)).toEqual([]);
    expect(JSON.parse(r.out).off ?? []).toEqual([]);
  });
});
