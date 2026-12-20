import { describe, expect, it } from "vitest";
import { compareVersions, type ProductReleases, releaseMatrix } from "../src/index.ts";

const engine = (n: number) => [{ name: "engine", least: String(n), declared: true }];
const product: ProductReleases = {
  product: "Sample gateway",
  compare: compareVersions,
  releases: [
    { version: "0.1.0", has: { engine: "1" }, carries: [{ flow: "x", version: "1.0.0" }] },
    {
      version: "0.2.0",
      has: { engine: "3" },
      carries: [
        { flow: "x", version: "1.0.0" },
        { flow: "x", version: "1.1.0" },
      ],
    },
    { version: "0.3.0", has: { engine: "3" }, carries: [], building: true },
  ],
};

describe("which release can run which version", () => {
  const rows = [
    { version: "2.0.0", needs: engine(4) },
    { version: "1.1.0", needs: engine(2) },
    { version: "1.0.0", needs: engine(1) },
  ];

  it("has a cell for each version and release, and the lowest release", () => {
    const m = releaseMatrix("x", rows, product);
    expect(m.known && m.rows.map((r) => [r.version, r.lowest, r.cells])).toEqual([
      ["2.0.0", null, ["no", "no", "no"]],
      ["1.1.0", "0.2.0", ["no", "ships", "runs"]],
      ["1.0.0", "0.1.0", ["ships", "ships", "runs"]],
    ]);
  });

  it("holds a version to everything it needs", () => {
    const needs = [...engine(1), { name: "gateway", least: "0.2.0", declared: true }];
    const gateway = {
      ...product,
      releases: product.releases.map((r) => ({ ...r, has: { ...r.has, gateway: r.version } })),
    };
    const m = releaseMatrix("y", [{ version: "1.0.0", needs }], gateway);
    expect(m.known && m.rows[0]).toMatchObject({ lowest: "0.2.0", cells: ["no", "runs", "runs"] });
  });

  it("does not guess about a need the release says nothing of", () => {
    const needs = [...engine(1), { name: "shell", least: "2", declared: true }];
    const m = releaseMatrix("y", [{ version: "1.0.0", needs }], product);
    expect(m.known && m.rows[0]).toMatchObject({
      lowest: undefined,
      cells: ["unknown", "unknown", "unknown"],
    });
  });

  it("does not know what it needs when the version cannot be read", () => {
    const m = releaseMatrix("x", [{ version: "1.1.0" }, { version: "7.0.0" }], product);
    expect(m.known && m.rows.map((r) => [r.lowest, r.cells])).toEqual([
      // Where it ships, it runs.
      [undefined, ["unknown", "ships", "unknown"]],
      [undefined, ["unknown", "unknown", "unknown"]],
    ]);
  });

  it("is not known for a product that gives no data", () => {
    expect(releaseMatrix("x", rows, null)).toEqual({ known: false });
    expect(releaseMatrix("x", rows, { ...product, releases: [] })).toEqual({ known: false });
  });
});
