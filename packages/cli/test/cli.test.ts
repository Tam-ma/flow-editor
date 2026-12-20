import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
    writeFileSync(join(dir, "bad.json"), discover.replace('"max_depth": 3', '"max_depth": 9'));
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
    const r = cli(["validate", "."]);
    expect(r.out).toContain("2 definition(s)");
  });

  it("explains its usage on a wrong call", () => {
    expect(cli([]).code).toBe(2);
    expect(cli(["validate", "--source", "nope", "x.json"]).err).toContain("unknown source");
  });
});
