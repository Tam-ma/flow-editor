import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { run } from "../src/run.ts";

const fixtures = fileURLToPath(new URL("../../source-desktop/fixtures/flows/", import.meta.url));
const discover = readFileSync(join(fixtures, "project.repos.discover", "1.0.0.json"), "utf8");

function cli(argv: string[], cwd = fixtures) {
  const out: string[] = [];
  const err: string[] = [];
  const code = run(argv, { out: (l) => out.push(l), err: (l) => err.push(l), cwd });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("flow-editor validate", () => {
  it("passes the shipped definition", () => {
    const r = cli(["validate", join("project.repos.discover", "1.0.0.json")]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("ok  ");
  });

  it("fails with file:line:column for an error", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    writeFileSync(
      join(dir, "bad.json"),
      discover.replace('"action": "repos.report"', '"action": "repos.vanish"'),
    );
    const r = cli(["validate", "bad.json"], dir);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/^bad\.json:30:\d+: error \[loosened-floor\]/m);
  });

  it("checks a version against --shipped and reports JSON on request", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    writeFileSync(join(dir, "edited.json"), discover.replace('"max_depth": 3', '"max_depth": 2'));
    const r = cli(
      [
        "validate",
        "--json",
        "--shipped",
        join(fixtures, "project.repos.discover", "1.0.0.json"),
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
  const sampleDir = join(fixtures, "project.review.sample");

  it("checks each version against the previous one in the same folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    const flow = join(dir, "project.repos.discover");
    mkdirSync(flow);
    writeFileSync(join(flow, "1.0.0.json"), discover);
    writeFileSync(
      join(flow, "1.0.1.json"),
      discover.replace('"1.0.0"', '"1.0.1"').replace('"stage_id": "find"', '"stage_id": "search"'),
    );
    const r = cli(["validate", "."], dir);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/1\.0\.1\.json:\d+:\d+: error \[version-bump\].*major/);
  });

  it("refuses --shipped that does not parse or names another flow", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    writeFileSync(join(dir, "bad.json"), "{");
    const r1 = cli(
      ["validate", "--shipped", "bad.json", join(fixtures, "project.repos.discover", "1.0.0.json")],
      dir,
    );
    expect(r1.code).toBe(2);
    const r2 = cli(
      [
        "validate",
        "--shipped",
        join(fixtures, "project.repos.discover", "1.0.0.json"),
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
    writeFileSync(join(dir, "a", "1.0.0.json"), discover);
    const sample = readFileSync(join(sampleDir, "1.2.0.json"), "utf8");
    writeFileSync(join(dir, "b", "1.2.0.json"), sample.replace('"range": "^1"', '"range": "^2"'));
    const r = cli(["validate", "--engine", "2", "."], dir);
    expect(r.out).toContain("[unsatisfied-range]");
  });

  it("resolves Windows absolute paths with the path module", () => {
    expect(
      cli(["validate", join(fixtures, "project.repos.discover", "1.0.0.json")], "/nowhere").code,
    ).toBe(0);
  });
});

describe("flow-editor validate, a flow with a failing version", () => {
  it("says the whole flow would be turned off", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    const flow = join(dir, "project.repos.discover");
    mkdirSync(flow);
    writeFileSync(join(flow, "1.0.0.json"), discover);
    writeFileSync(
      join(flow, "1.1.0.json"),
      discover
        .replace('"1.0.0"', '"1.1.0"')
        .replace('"action": "repos.report"', '"action": "repos.vanish"'),
    );
    const r = cli(["validate", "."], dir);
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      "flow project.repos.discover would be turned off: a version fails to load",
    );
  });

  it("checks against a chosen engine with --engine", () => {
    const sample = join(fixtures, "project.review.sample", "1.2.0.json");
    expect(cli(["validate", sample]).out).toContain("[needs-newer-engine]");
    const r = cli([
      "validate",
      "--engine",
      "2",
      sample,
      join(fixtures, "project.repos.discover", "1.0.0.json"),
    ]);
    expect(r.code).toBe(0);
  });
});

describe("flow-editor validate, review of PR #2", () => {
  function flowDir() {
    const dir = mkdtempSync(join(tmpdir(), "fe-cli-"));
    const flow = join(dir, "flows", "project.repos.discover");
    mkdirSync(flow, { recursive: true });
    writeFileSync(join(flow, "1.0.0.json"), discover);
    return { dir, flow };
  }

  it("names the flow from its folder when a version does not parse", () => {
    const { dir, flow } = flowDir();
    writeFileSync(join(flow, "1.0.1.json"), "{");
    const r = cli(["validate", "--json", "."], dir);
    expect(JSON.parse(r.out).off).toEqual(["project.repos.discover"]);
  });

  it("names the folder's flow even when the file declares another id", () => {
    const { dir, flow } = flowDir();
    writeFileSync(
      join(flow, "1.0.1.json"),
      discover.replace('"1.0.0"', '"1.0.1"').replace('"project.repos.discover"', '"project.other"'),
    );
    const r = cli(["validate", "--json", "."], dir);
    expect(JSON.parse(r.out).off).toEqual(["project.repos.discover"]);
  });

  it("does not call an editorial error a load failure", () => {
    const { dir, flow } = flowDir();
    writeFileSync(
      join(flow, "1.0.1.json"),
      discover.replace('"1.0.0"', '"1.0.1"').replace('"stage_id": "find"', '"stage_id": "search"'),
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
