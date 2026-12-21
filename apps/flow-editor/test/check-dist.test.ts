import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MARKS, marked } from "../scripts/check-dist.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("the packaged page's check", () => {
  it("finds the in-memory host in any script of the page, and nothing in a page without it", () => {
    const dir = mkdtempSync(join(tmpdir(), "fe-dist-"));
    dirs.push(dir);
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<script type=module src=/assets/index.js></script>");
    writeFileSync(join(dir, "assets", "index.js"), "const app = 1;");
    expect(marked(dir)).toEqual([]);
    writeFileSync(join(dir, "assets", "memory-1.js"), 'window.__memoryHost=h;"/memory/flows"');
    expect(marked(dir)).toEqual([
      { file: join(dir, "assets", "memory-1.js"), marks: ["__memoryHost", "/memory/flows"] },
    ]);
  });

  it("looks for what only the made-up host and updater have", () => {
    expect(MARKS).toContain("__release");
    expect(MARKS).toContain("no restart was asked for");
  });
});
