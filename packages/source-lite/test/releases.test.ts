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

/** Cargo manifests, whose version is the gateway's. */
const CORE = "crates/tamma-brain-core/Cargo.toml";
const WORKSPACE =
  '[workspace]\nmembers = [\n  "crates/tamma-brain-core",\n]\n\n[workspace.package]\nversion = "0.2.0"\nedition = "2021"\n\n[workspace.dependencies]\nserde = { version = "1" }\n';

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

  it("is refused where tamma-brain refuses it: numbers as written, repeated fields, the note", () => {
    const good = JSON.stringify({
      ...release("0.3.0", 4),
      packs: [
        {
          pack_id: "p",
          version: "1.0.0",
          playbooks: [
            {
              flow_id: "a",
              flow_version: "1.0.0",
              requires: { engine: ">=1", gateway: ">=0.1.0" },
            },
          ],
        },
      ],
    });
    const read = (t: string) => parseLiteRelease(path("0.3.0"), t);
    expect(read(good).engine).toBe(4);
    const engine = (n: string) => good.replace('"engine":4', `"engine":${n}`);
    expect(read(engine("4294967295")).engine).toBe(4294967295);
    for (const n of ["4294967296", "3.0", "3e0", "-1", "-0", "1e400", '3,"engine":3']) {
      expect(() => read(engine(n)), n).toThrow(path("0.3.0"));
    }
    const note = (v: string) => good.replace(/^\{/, `{"note":${v},`);
    expect(read(note('"why"')).note).toBe("why");
    expect(read(note("null"))).not.toHaveProperty("note");
    for (const v of ["false", "0", "{}", "[]"]) expect(() => read(note(v)), v).toThrow("note");
    expect(() => read(`\uFEFF${good}`)).toThrow("byte order mark");
    for (const [once, twice] of [
      ['"gateway":"0.3.0"', '"gateway":"0.3.0","gateway":"0.3.0"'],
      ['"version":"1.0.0"', '"version":"1.0.0","version":"1.0.0"'],
      ['"flow_id":"a"', '"flow_id":"a","flow_id":"a"'],
      ['"engine":">=1"', '"engine":">=1","engine":">=1"'],
    ] as const) {
      expect(() => read(good.replace(once, twice)), twice).toThrow("twice");
    }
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
      { file: path("0.2.0"), message: expect.stringContaining("not valid JSON") },
    ]);
    expect(readLiteReleases(checkout({}))).toEqual({ releases: [], problems: [] });
  });

  it("comes with the contract of a checkout", () => {
    const root = checkout({
      [LITE_SCHEMA_PATH]: JSON.stringify(pinnedContract.schema),
      [LITE_CATALOG_PATH]: JSON.stringify(pinnedContract.catalog),
      "Cargo.toml": WORKSPACE,
      [CORE]: '[package]\nname = "x"\nversion.workspace = true\n',
      ...releaseText,
    });
    const c = readLiteContract(root);
    expect(c.releases).toEqual(samples);
    expect(c.build).toEqual({ gateway: "0.2.0", engine: 3 });
    expect(c.releaseProblems).toBeUndefined();
  });

  it("comes with the gateway the checkout builds, from its Cargo manifests", () => {
    const build = (files: Record<string, string>) => {
      const c = readLiteContract(
        checkout({
          [LITE_SCHEMA_PATH]: JSON.stringify(pinnedContract.schema),
          [LITE_CATALOG_PATH]: JSON.stringify(pinnedContract.catalog),
          ...files,
        }),
      );
      return c.build?.gateway ?? c.releaseProblems;
    };
    const core = "[package]\nversion.workspace = true\n";
    expect(build({ "Cargo.toml": WORKSPACE.replaceAll("\n", "\r\n"), [CORE]: core })).toBe("0.2.0");
    expect(
      build({ "Cargo.toml": WORKSPACE, [CORE]: "[package]\nversion = { workspace = true }\n" }),
    ).toBe("0.2.0");
    // The crate's own version, when it has one.
    expect(build({ "Cargo.toml": WORKSPACE, [CORE]: "[package]\nversion = '0.7.0' # own\n" })).toBe(
      "0.7.0",
    );
    // A problem, not a guess.
    for (const files of [
      {},
      { "Cargo.toml": WORKSPACE },
      { [CORE]: core },
      { "Cargo.toml": '[workspace.dependencies]\nversion = "9.0.0"\n', [CORE]: core },
      { "Cargo.toml": WORKSPACE.replace("0.2.0", "0.2"), [CORE]: core },
    ] as Record<string, string>[]) {
      expect(build(files)).toEqual([
        { file: "Cargo.toml", message: expect.stringContaining("gateway version") },
      ]);
    }
  });
});

describe("the gateway an engine came with", () => {
  it("is the oldest released one that has it, or the one being built", () => {
    const all = [release("0.1.0", 1), release("0.2.0", 3)];
    const build = { gateway: "0.3.0", engine: 4 };
    expect([1, 2, 3, 4, 9].map((e) => gatewayFor(e, all, build))).toEqual([
      "0.1.0",
      "0.2.0",
      "0.2.0",
      "0.3.0",
      "0.3.0",
    ]);
    expect(gatewayFor(1, [], build)).toBe("0.3.0");
    // Without the build's own, no answer is right.
    expect(gatewayFor(1, all, undefined)).toBeUndefined();
  });

  it("counts what is released and the build itself, not a manifest of it", () => {
    const of = (base: LiteRelease[], gateway: string, engine: number) =>
      trustedReleases(base, { gateway, engine }).map((r) => [r.gateway, r.engine]);
    const base = [release("0.1.0", 1), release("0.2.0", 3)];
    const all = [
      ["0.1.0", 1],
      ["0.2.0", 3],
    ];
    expect(of(base, "0.3.0", 4)).toEqual([...all, ["0.3.0", 4]]);
    expect(of(base, "0.2.0", 3)).toEqual(all);
    expect(of([release("0.1.0", 1), release("0.2.0", 1)], "0.2.0", 3)).toEqual(all);
    expect(of([], "0.2.0", 3)).toEqual([["0.2.0", 3]]);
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
