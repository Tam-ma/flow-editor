import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { run } from "../src/run.ts";

const fixtures = fileURLToPath(new URL("../../source-desktop/fixtures/flows/", import.meta.url));
const listing = readFileSync(join(fixtures, "sample.repos.list", "1.0.0.json"), "utf8");

function cli(argv: string[], cwd = fixtures) {
  const out: string[] = [];
  const err: string[] = [];
  const code = run(argv, { out: (l) => out.push(l), err: (l) => err.push(l), cwd });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("flow-editor validate", () => {
  it("passes the shipped definition", () => {
    const r = cli(["validate", join("sample.repos.list", "1.0.0.json")]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("ok  ");
  });

  it("fails with file:line:column for an error", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    writeFileSync(join(dir, "bad.json"), listing.replace('"max_depth": 1', '"max_depth": 9'));
    const r = cli(["validate", "bad.json"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^bad\.json:28:\d+: error \[loosened-floor\]/m);
    // Desktop's loader refuses it too: it lowers no value in silence.
    expect(r.out).toContain("flow sample.repos.list would be turned off");
  });

  it("checks a version against --shipped and reports JSON on request", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    writeFileSync(join(dir, "edited.json"), listing.replace('"max_depth": 1', '"max_depth": 2'));
    const r = cli(
      [
        "validate",
        "--json",
        "--shipped",
        join(fixtures, "sample.repos.list", "1.0.0.json"),
        "edited.json",
      ],
      dir,
    );
    expect(r.code).toBe(1);
    const report = JSON.parse(r.out);
    expect(report.files[0].issues.map((i: { code: string }) => i.code)).toEqual(["version-bump"]);
  });

  it("walks a folder and skips schema files", () => {
    const r = cli(["validate", "--engine", "2", "."]);
    expect(r.out).toContain("2 definition(s)");
  });

  it("explains its usage on a wrong call", () => {
    expect(cli([]).code).toBe(2);
    expect(cli(["validate", "--source", "nope", "x.json"]).err).toContain("unknown source");
  });
});

describe("flow-editor validate, versions and calls", () => {
  const sampleDir = join(fixtures, "sample.review");

  it("checks each version against the previous one in the same folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    const flow = join(dir, "sample.repos.list");
    mkdirSync(flow);
    writeFileSync(join(flow, "1.0.0.json"), listing);
    writeFileSync(
      join(flow, "1.0.1.json"),
      listing.replace('"1.0.0"', '"1.0.1"').replace('"stage_id": "scan"', '"stage_id": "search"'),
    );
    const r = cli(["validate", "."], dir);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(
      /1\.0\.1\.json:\d+:\d+: error \[version-bump\].*needs version 2\.0\.0 or higher/,
    );
    expect(r.out).toContain("previous 1.0.0");
    expect(r.out).not.toContain("published 1.0.0");
    // With --shipped, the baseline is called published.
    const shipped = cli(
      ["validate", "--shipped", join(flow, "1.0.0.json"), join(flow, "1.0.1.json")],
      dir,
    );
    expect(shipped.code).toBe(1);
    expect(shipped.out).toContain("published 1.0.0");
  });

  it("refuses --shipped that does not parse or names another flow", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    writeFileSync(join(dir, "bad.json"), "{");
    const r1 = cli(
      ["validate", "--shipped", "bad.json", join(fixtures, "sample.repos.list", "1.0.0.json")],
      dir,
    );
    expect(r1.code).toBe(2);
    const r2 = cli(
      [
        "validate",
        "--shipped",
        join(fixtures, "sample.repos.list", "1.0.0.json"),
        join(sampleDir, "1.2.0.json"),
      ],
      dir,
    );
    expect(r2.code).toBe(2);
    expect(r2.err).toContain("another flow");
  });

  it("checks sub-flow calls against the flows it was given", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    mkdirSync(join(dir, "a"));
    mkdirSync(join(dir, "b"));
    writeFileSync(join(dir, "a", "1.0.0.json"), listing);
    const sample = readFileSync(join(sampleDir, "1.2.0.json"), "utf8");
    writeFileSync(join(dir, "b", "1.2.0.json"), sample.replace('"range": "^1"', '"range": "^2"'));
    const r = cli(["validate", "--engine", "2", "."], dir);
    expect(r.out).toContain("[unsatisfied-range]");
  });

  it("resolves Windows absolute paths with the path module", () => {
    expect(
      cli(["validate", join(fixtures, "sample.repos.list", "1.0.0.json")], "/nowhere").code,
    ).toBe(0);
  });
});

describe("flow-editor validate, a flow with a failing version", () => {
  it("says the whole flow would be turned off", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    const flow = join(dir, "sample.repos.list");
    mkdirSync(flow);
    writeFileSync(join(flow, "1.0.0.json"), listing);
    writeFileSync(
      join(flow, "1.1.0.json"),
      listing
        .replace('"1.0.0"', '"1.1.0"')
        .replace('"action": "repos.report"', '"action": "repos.vanish"'),
    );
    const r = cli(["validate", "."], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain("flow sample.repos.list would be turned off: a version fails to load");
  });

  it("checks against a chosen engine with --engine", () => {
    const sample = join(fixtures, "sample.review", "1.2.0.json");
    expect(cli(["validate", sample]).out).toContain("[needs-newer-engine]");
    const r = cli([
      "validate",
      "--engine",
      "2",
      sample,
      join(fixtures, "sample.repos.list", "1.0.0.json"),
    ]);
    expect(r.code).toBe(0);
  });
});

describe("flow-editor validate, review of PR #2", () => {
  function flowDir() {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    const flow = join(dir, "flows", "sample.repos.list");
    mkdirSync(flow, { recursive: true });
    writeFileSync(join(flow, "1.0.0.json"), listing);
    return { dir, flow };
  }

  it("names the flow from its folder when a version does not parse", () => {
    const { dir, flow } = flowDir();
    writeFileSync(join(flow, "1.0.1.json"), "{");
    const r = cli(["validate", "--json", "."], dir);
    expect(JSON.parse(r.out).off).toEqual(["sample.repos.list"]);
  });

  it("names the folder's flow even when the file declares another id", () => {
    const { dir, flow } = flowDir();
    writeFileSync(
      join(flow, "1.0.1.json"),
      listing.replace('"1.0.0"', '"1.0.1"').replace('"sample.repos.list"', '"project.other"'),
    );
    const r = cli(["validate", "--json", "."], dir);
    expect(JSON.parse(r.out).off).toEqual(["sample.repos.list"]);
  });

  it("does not call an editorial error a load failure", () => {
    const { dir, flow } = flowDir();
    writeFileSync(
      join(flow, "1.0.1.json"),
      listing.replace('"1.0.0"', '"1.0.1"').replace('"stage_id": "scan"', '"stage_id": "search"'),
    );
    const r = cli(["validate", "--json", "."], dir);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out).off).toEqual([]);
  });

  it("takes --engine as decimal digits within u32", () => {
    expect(cli(["validate", "--engine", "1e1", "x.json"]).code).toBe(2);
    expect(cli(["validate", "--engine", "4294967296", "x.json"]).code).toBe(2);
  });
});
