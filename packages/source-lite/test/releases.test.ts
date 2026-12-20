// Release manifests: what each gateway version runs and ships.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  gatewayFor,
  LITE_CATALOG_PATH,
  LITE_SCHEMA_PATH,
  type LiteRelease,
  parseLiteRelease,
  pinnedContract,
  releasedPlaybooks,
  trustedReleases,
} from "../src/index.ts";
import { readLiteContract, readLiteReleases } from "../src/node.ts";
import { releaseText } from "./helpers.ts";

const release = (gateway: string, engine: number): LiteRelease => ({
  schema: "tamma.lite-release.v1",
  gateway,
  engine,
  packs: [],
});
const path = (v: string) => `deploy/lite/releases/${v}.json`;
const samples = Object.entries(releaseText).map(([p, t]) => parseLiteRelease(p, t));
function checkout(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "fe-rel-"));
  for (const [p, body] of Object.entries(files)) {
    const file = join(root, ...p.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  return root;
}

describe("a release manifest", () => {
  it("is read into a typed model", () => {
    const r = parseLiteRelease(path("0.2.0"), releaseText[path("0.2.0")] as string);
    expect([r.gateway, r.engine, r.packs.map((p) => p.version)]).toEqual([
      "0.2.0",
      3,
      ["1.0.0", "1.1.0", "1.1.1"],
    ]);
    expect(r.packs[2]?.playbooks[0]).toEqual({
      flow_id: "paper-plane",
      flow_version: "1.1.1",
      requires: { engine: ">=2", gateway: ">=0.2.0" },
    });
    // The pinned contract says which gateway has which engine, and names no flow.
    expect(pinnedContract.releases).toEqual([release("0.1.0", 1), release("0.2.0", 3)]);
  });

  it("may have fields a later tamma-brain adds", () => {
    const text = JSON.stringify({ ...release("1.0.0", 5), date: "2027-01-01" });
    expect(parseLiteRelease(path("1.0.0"), text).engine).toBe(5);
  });

  it("is refused when it is not one, with its path", () => {
    const good = release("0.3.0", 4);
    const playbook = { flow_id: "a", flow_version: "1.0.0", requires: { engine: ">=1" } };
    for (const bad of [
      "{",
      "null",
      JSON.stringify({ ...good, schema: "tamma.lite-release.v2" }),
      JSON.stringify({ ...good, gateway: "0.3.1" }),
      JSON.stringify({ ...good, engine: "4" }),
      JSON.stringify({ ...good, engine: 1.5 }),
      JSON.stringify({ ...good, packs: {} }),
      JSON.stringify({ ...good, packs: [{ pack_id: "p", version: "1.0.0" }] }),
      JSON.stringify({
        ...good,
        packs: [{ pack_id: "p", version: "1.0.0", playbooks: [playbook] }],
      }),
    ]) {
      expect(() => parseLiteRelease(path("0.3.0"), bad), bad).toThrow(path("0.3.0"));
    }
  });

  it("is read from a checkout, oldest gateway first, and a bad one does not hide the rest", () => {
    const root = checkout({
      [path("0.10.0")]: JSON.stringify(release("0.10.0", 4)),
      [path("0.9.0")]: JSON.stringify(release("0.9.0", 3)),
      [path("0.2.0")]: "{",
      "deploy/lite/releases/README.md": "not a manifest",
    });
    const r = readLiteReleases(root);
    expect(r.releases.map((x) => x.gateway)).toEqual(["0.9.0", "0.10.0"]);
    expect(r.problems).toEqual([
      { file: path("0.2.0"), message: expect.stringContaining("not JSON") },
    ]);
    expect(readLiteReleases(checkout({}))).toEqual({ releases: [], problems: [] });
  });

  it("comes with the contract of a checkout", () => {
    const root = checkout({
      [LITE_SCHEMA_PATH]: JSON.stringify(pinnedContract.schema),
      [LITE_CATALOG_PATH]: JSON.stringify(pinnedContract.catalog),
      ...releaseText,
    });
    expect(readLiteContract(root).releases).toEqual(samples);
  });
});

describe("the gateway an engine came with", () => {
  it("is the oldest released one that has it, or the newest there is", () => {
    const all = [release("0.3.0", 4), release("0.1.0", 1), release("0.2.0", 3)];
    expect([1, 2, 3, 4, 9].map((e) => gatewayFor(e, all))).toEqual([
      "0.1.0",
      "0.2.0",
      "0.2.0",
      "0.3.0",
      "0.3.0",
    ]);
    expect(gatewayFor(1, [])).toBeUndefined();
  });

  it("counts only what is released and the newest of this change", () => {
    const base = [release("0.1.0", 1), release("0.2.0", 3)];
    const head = [
      // Claiming an old gateway had a newer engine would lower the minimum.
      release("0.1.5", 9),
      release("0.2.0", 9),
      release("0.3.0", 4),
    ];
    const trusted = trustedReleases(base, head).map((r) => [r.gateway, r.engine]);
    expect(trusted).toEqual([
      ["0.1.0", 1],
      ["0.2.0", 3],
      ["0.3.0", 4],
    ]);
    expect(trustedReleases(base, [release("0.1.5", 9)])).toEqual(base);
    expect(trustedReleases([], head).map((r) => r.gateway)).toEqual(["0.3.0"]);
  });
});

describe("the playbook versions released", () => {
  it("each have their minimum gateway and the gateways that ship them", () => {
    const rows = releasedPlaybooks(samples);
    expect(rows).toHaveLength(8);
    const of = (flow: string, version: string) =>
      rows.find((r) => r.flow === flow && r.version === version);
    expect(of("sample-pack/paper-plane", "1.1.1")).toEqual({
      flow: "sample-pack/paper-plane",
      version: "1.1.1",
      engine: 2,
      minGateway: "0.2.0",
      packs: ["1.1.1"],
      gateways: ["0.2.0"],
    });
    expect(of("sample-pack/quick-card", "1.1.0")).toEqual({
      flow: "sample-pack/quick-card",
      version: "1.1.0",
      engine: 1,
      minGateway: "0.1.0",
      packs: ["1.1.0", "1.1.1"],
      gateways: ["0.1.0", "0.2.0"],
    });
    expect(rows.filter((r) => r.flow === "sample-pack/paper-plane").map((r) => r.version)).toEqual([
      "1.0.0",
      "1.1.0",
      "1.1.1",
    ]);
  });
});
