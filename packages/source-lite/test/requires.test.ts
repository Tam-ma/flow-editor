// The engine and gateway a playbook needs, as tamma-brain-flows works them out (its
// src/requires.rs), and how the editor reads, checks and sets `requires`.
import { validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  checkVersions,
  type LiteActionCatalog,
  type LiteContract,
  type LitePack,
  type LiteRelease,
  liteAdapter,
  liteCatalog,
  liteEditor,
  minimumRequires,
  parseRequires,
  pinnedContract,
  validatePack,
  validatePacks,
  workflowFeatures,
  writePack,
} from "../src/index.ts";
import { changed, pack, packText, text } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);
const last = { gateway: "0.3.0", engine: 4 };
const release = (gateway: string, engine: number): LiteRelease => ({
  schema: "tamma.lite-release.v1",
  gateway,
  engine,
  packs: [],
});
/** A checkout's contract with these releases and build, and an engine 4 feature. */
function later(
  releases: LiteRelease[] | undefined,
  build: LiteContract["build"] = last,
): LiteActionCatalog {
  const c = structuredClone(pinnedContract.catalog);
  c.engine.current = 4;
  c.engine.features["field:WorkflowDef.child_only"] = 4;
  const { releases: _, build: __, ...rest } = pinnedContract;
  return liteCatalog({
    ...rest,
    catalog: c,
    ...(releases ? { releases } : {}),
    ...(build ? { build } : {}),
  });
}
const three = [release("0.1.0", 1), release("0.2.0", 3), release("0.3.0", 4)];
const declare = (engine: string, gateway: string, more: (p: LitePack) => void = () => {}) =>
  changed("1.1.1", (p) => {
    p.version = "1.1.2";
    p.workflows[0]!.version = "1.1.2";
    p.workflows[0]!.changelog = "Says what it needs";
    p.workflows[0]!.requires = { engine, gateway };
    more(p);
  });
const requiresCodes = (p: LitePack, cat = catalog) =>
  checkVersions(p, [pack("1.1.1")], cat)
    .map((f) => f.code)
    .filter((c) => c.startsWith("requires"));

describe("requires", () => {
  it("is two minimums", () => {
    expect(parseRequires({ engine: ">=3", gateway: ">=0.2.0" })).toMatchObject({
      engine: 3,
      gateway: { major: 0n, minor: 2n, patch: 0n },
    });
    for (const [engine, gateway] of [
      ["3", ">=0.2.0"],
      [">=0", ">=0.2.0"],
      [">=+3", ">=0.2.0"],
      ["^3", ">=0.2.0"],
      [">=", ">=0.2.0"],
      [">=3", "0.2.0"],
      [">=3", ">=0.2"],
    ]) {
      expect(parseRequires({ engine, gateway }), `${engine} ${gateway}`).toBeNull();
    }
    expect(parseRequires({ engine: ">=3" })).toBeNull();
    expect(parseRequires({ engine: ">=3", gateway: ">=0.2.0", more: 1 })).toBeNull();
    expect(parseRequires(null)).toBeNull();
  });

  it("finds every feature the shipped packs use in the catalog", () => {
    const known = pinnedContract.catalog.engine.features;
    const kinds = new Set<string>();
    for (const version of ["1.0.0", "1.1.0", "1.1.1"] as const) {
      for (const w of pack(version).workflows) {
        for (const f of workflowFeatures(w, catalog).keys()) {
          expect(known[f], `${version} ${f}`).toBeDefined();
          kinds.add(f.split(":")[0] as string);
        }
      }
    }
    const all = new Set(Object.keys(known).map((k) => k.split(":")[0]));
    all.delete("event_field");
    expect([...kinds].sort()).toEqual([...all].sort());
  });

  it("follows the checkout's schema to a field this editor has never heard of", () => {
    const schema = structuredClone(pinnedContract.schema) as {
      definitions: Record<string, { properties: Record<string, unknown> }>;
    };
    schema.definitions.SpawnDef!.properties.budget = { $ref: "#/definitions/BudgetDef" };
    schema.definitions.BudgetDef = { properties: { turns: { type: "integer" } } };
    const cat = liteCatalog({ ...pinnedContract, schema });
    const w = changed("1.0.0", (p) => {
      const s = p.workflows[2]!.stages.find((x) => x.spawn?.length)!;
      (s.spawn![0] as unknown as Record<string, unknown>).budget = { turns: 3 };
    }).workflows[2]!;
    const used = workflowFeatures(w, cat);
    expect(used.get("field:BudgetDef.turns")).toMatch(/\/spawn\/0\/budget\/turns$/);
  });

  it("needs the oldest engine with its features, and the oldest gateway with that engine", () => {
    const cat = later(three);
    const [w] = pack("1.1.1").workflows;
    // Declaring requires is itself an engine 3 feature.
    expect(minimumRequires(w, cat)).toEqual({
      engine: 3,
      gateway: "0.2.0",
      because: [
        "field:RequiresDef.engine",
        "field:RequiresDef.gateway",
        "field:WorkflowDef.requires",
      ],
    });
    expect(minimumRequires({ ...w, child_only: true }, cat)).toEqual({
      engine: 4,
      gateway: "0.3.0",
      because: ["field:WorkflowDef.child_only"],
    });
  });

  it("is checked on new versions, and left alone on published ones", () => {
    const cat = later(three);
    const base = pack("1.1.1");
    expect(checkVersions(base, [base], cat)).toEqual([]);
    const missing = declare(">=3", ">=0.2.0", (p) => void delete p.workflows[0]!.requires);
    expect(requiresCodes(missing, cat)).toEqual(["requires-missing"]);
    expect(requiresCodes(declare(">=2", ">=0.2.0"), cat)).toEqual(["requires-too-low"]);
    expect(requiresCodes(declare(">=3", ">=0.1.0"), cat)).toEqual(["requires-too-low"]);
    expect(requiresCodes(declare(">=3", ">=0.2.0"), cat)).toEqual([]);
    expect(requiresCodes(declare(">=4", ">=0.3.0"), cat)).toEqual([]);
    // Engine 4 came with gateway 0.3.0.
    expect(requiresCodes(declare(">=4", ">=0.2.0"), cat)).toEqual(["requires-too-low"]);
  });

  it("is refused with what to write, at its place", () => {
    const at = (p: LitePack) =>
      validatePack(text(p), { catalog, shipped: packText["1.1.1"] }).map((i) => [
        i.code,
        i.severity,
        i.pointer,
        i.message,
      ]);
    const write = 'Engine ">=3" and Gateway ">=0.2.0", or higher';
    const missing = declare("", "", (p) => {
      p.workflows[0]!.title = "Another title";
      delete p.workflows[0]!.requires;
    });
    expect(at(missing)).toEqual([
      [
        "engine-too-low",
        "error",
        "/workflows/0/requires",
        `playbook paper-plane is new, so it must say which engine and gateway it needs: ${write}`,
      ],
    ]);
    const low = `playbook paper-plane uses things that need a newer engine or gateway: write ${write}`;
    expect(at(declare(">=2", ">=0.2.0"))).toEqual([
      ["engine-too-low", "error", "/workflows/0/requires/engine", low],
    ]);
    expect(at(declare(">=3", ">=0.1.0"))).toEqual([
      ["engine-too-low", "error", "/workflows/0/requires/gateway", low],
    ]);
    expect(at(declare(">=3", ">=0.2.0"))).toEqual([]);
  });

  it("is checked in the open flow too, once", () => {
    const doc = text(declare(">=2", ">=0.2.0"));
    for (const shipped of [undefined, packText["1.1.1"]]) {
      const r = validateText(liteAdapter("paper-plane"), doc, {
        catalog,
        ...(shipped ? { shipped } : {}),
      });
      expect(r.issues.map((i) => i.code)).toEqual(["engine-too-low"]);
      expect(r.issues[0]?.rule).toBe("requires-too-low");
    }
  });

  it("is not asked of a version when nothing says what was published", () => {
    expect(validatePack(packText["1.1.1"], { catalog })).toEqual([]);
    expect(validatePacks([{ text: packText["1.1.1"] }], { catalog })).toEqual([[]]);
    const low = { text: text(declare(">=2", ">=0.2.0")) };
    expect(validatePacks([low], { catalog })[0]?.map((i) => i.code)).toEqual(["engine-too-low"]);
  });

  it("counts the gateway of the checkout itself, whatever manifests there are", () => {
    const build = { gateway: "0.2.0", engine: 3 };
    // The manifest of 0.2.0 is missing, then all of them.
    for (const releases of [[release("0.1.0", 1)], [], undefined]) {
      const cat = later(releases, build);
      const f = checkVersions(declare(">=3", ">=0.1.0"), [pack("1.1.1")], cat);
      expect(f.map((x) => x.code)).toEqual(["requires-too-low"]);
      expect(f[0]?.message).toContain('{"engine": ">=3", "gateway": ">=0.2.0"}');
      expect(requiresCodes(declare(">=3", ">=0.2.0"), cat)).toEqual([]);
    }
    // A manifest for this build that says otherwise counts for nothing.
    const wrong = later([release("0.1.0", 1), release("0.2.0", 1)], build);
    expect(requiresCodes(declare(">=3", ">=0.2.0"), wrong)).toEqual([]);
  });

  it("is an error, never a pass, when the checkout's own gateway is not known", () => {
    for (const releases of [three, [], undefined]) {
      const { build: _, ...contract } = later(releases).lite.contract;
      const cat = liteCatalog(contract);
      const doc = declare(">=3", ">=0.2.0");
      const f = checkVersions(doc, [pack("1.1.1")], cat);
      expect(f.map((x) => [x.code, x.pointer])).toEqual([
        ["requires-unverified", "/workflows/0/requires/gateway"],
      ]);
      // Without what was published too, and what was published stays as it is.
      const codes = (p: LitePack, shipped?: string) =>
        validatePack(text(p), { catalog: cat, ...(shipped ? { shipped } : {}) }).map((i) => i.code);
      expect(codes(doc)).toEqual(["engine-too-low"]);
      expect(codes(pack("1.1.1"), packText["1.1.1"])).toEqual([]);
      const gateway = liteEditor(0, cat).requirements?.(doc, cat)[1];
      expect(gateway).toMatchObject({ met: false });
      expect(gateway).not.toHaveProperty("minimum");
    }
    // What to write for the engine is known all the same.
    const { build: _, ...contract } = pinnedContract;
    const low = checkVersions(declare(">=2", ">=0.2.0"), [pack("1.1.1")], liteCatalog(contract));
    expect(low.map((x) => x.code)).toEqual(["requires-too-low"]);
    expect(low[0]?.message).toContain('"engine": ">=3"');
  });

  it("may not be newer than the checkout's own gateway", () => {
    const at = (gateway: string, releases: LiteRelease[]) =>
      validatePack(text(declare(">=3", gateway)), {
        catalog: later(releases, { gateway: "0.2.0", engine: 3 }),
      }).map((i) => i.code);
    expect(at(">=0.2.0", [])).toEqual([]);
    expect(at(">=0.2.1", [])).toEqual(["needs-newer-engine"]);
  });

  it("is not asked by a checkout whose packs cannot say it", () => {
    const schema = structuredClone(pinnedContract.schema) as {
      definitions: { WorkflowDef: { properties: Record<string, unknown> } };
    };
    delete schema.definitions.WorkflowDef.properties.requires;
    const cat = liteCatalog({ ...pinnedContract, schema });
    expect(checkVersions(pack("1.1.1"), [pack("1.1.0")], cat)).toEqual([]);
    expect(liteEditor(0, cat).requirements?.(pack("1.1.1"), cat)).toEqual([]);
  });

  it("gates a workflow by the chosen engine", () => {
    const doc = text(declare(">=3", ">=0.2.0"));
    const at = (engine: number) =>
      validatePack(doc, { catalog, engine }).map((i) => [i.code, i.pointer]);
    expect(at(3)).toEqual([]);
    expect(at(2)).toEqual([["needs-newer-engine", "/workflows/0/requires/engine"]]);
  });
});

describe("requires in the editor", () => {
  const ed = liteEditor("paper-plane", catalog);

  it("is read with the lowest values allowed", () => {
    const of = (p: LitePack) =>
      ed.requirements?.(p, catalog).map((r) => [r.path.join("."), r.declared, r.minimum, r.met]);
    expect(of(pack("1.1.1"))).toEqual([
      ["requires.engine", undefined, ">=3", false],
      ["requires.gateway", undefined, ">=0.2.0", false],
    ]);
    expect(of(declare(">=3", ">=0.1.0"))).toEqual([
      ["requires.engine", ">=3", ">=3", true],
      ["requires.gateway", ">=0.1.0", ">=0.2.0", false],
    ]);
    const [engine, gateway] = ed.requirements?.(pack("1.1.1"), catalog) ?? [];
    expect(engine?.why).toContain("the Requires field");
    expect(engine?.why).not.toMatch(/\w:\w/);
    expect(gateway?.why).toContain("engine 3");
    // A higher engine needs a gateway that has it.
    const cat = later(three);
    const r = liteEditor(0, cat).requirements?.(declare(">=4", ">=0.2.0"), cat);
    expect(r?.[1]).toMatchObject({ minimum: ">=0.3.0", met: false });
  });

  it("sets one value and fills in the other, which the format asks for", () => {
    const one = ed.setField(pack("1.1.1"), ["requires", "engine"], ">=3");
    expect(one.workflows[0]?.requires).toEqual({ engine: ">=3", gateway: ">=0.2.0" });
    const other = ed.setField(pack("1.1.1"), ["requires", "gateway"], ">=1.0.0");
    expect(other.workflows[0]?.requires).toEqual({ engine: ">=3", gateway: ">=1.0.0" });
    // What is there already is the person's.
    const kept = ed.setField(declare(">=3", ">=0.9.0"), ["requires", "engine"], ">=5");
    expect(kept.workflows[0]?.requires).toEqual({ engine: ">=5", gateway: ">=0.9.0" });
    const whole = ed.setField(kept, ["requires"], { engine: ">=3", gateway: ">=0.2.0" });
    expect(whole.workflows[0]?.requires).toEqual({ engine: ">=3", gateway: ">=0.2.0" });
    expect(ed.setField(whole, ["requires"], undefined).workflows[0]).not.toHaveProperty("requires");
  });

  it("takes its minimums from the catalog it was made with, as the inspector does", () => {
    // Engine 3 came with gateway 0.4.0 in this checkout.
    const cat = liteCatalog({
      ...pinnedContract,
      releases: [release("0.1.0", 1), release("0.4.0", 3)],
      build: { gateway: "0.4.0", engine: 3 },
    });
    const editor = liteAdapter("paper-plane", cat).editor!;
    const shown = editor.requirements?.(pack("1.1.1"), cat).map((r) => r.minimum);
    expect(shown).toEqual([">=3", ">=0.4.0"]);
    const set = editor.setField(pack("1.1.1"), ["requires", "engine"], ">=3");
    expect(set.workflows[0]?.requires).toEqual({ engine: ">=3", gateway: ">=0.4.0" });
  });

  it("changes nothing when what is cleared is not there", () => {
    const before = liteAdapter(0).parse(packText["1.1.1"]).doc as LitePack;
    for (const path of [
      ["requires"],
      ["requires", "engine"],
      ["requires", "gateway"],
      ["nothing", "of", "this"],
    ]) {
      const after = ed.setField(before, path, undefined);
      expect(after, path.join(".")).toEqual(before);
      expect(writePack(packText["1.1.1"], after)).toBe(packText["1.1.1"]);
    }
    const stage = ed.setStepField(before, "measure", ["spawn", "0", "version"], undefined);
    expect(writePack(packText["1.1.1"], stage)).toBe(packText["1.1.1"]);
    // Nor when the holder is not an object.
    const odd = changed("1.1.1", (p) => {
      (p.workflows[0] as unknown as Record<string, unknown>).requires = null;
    });
    expect(ed.setField(odd, ["requires", "gateway"], undefined)).toEqual(odd);
  });

  it("writes only that", () => {
    const original = packText["1.1.1"];
    const read = (t: string) => liteAdapter(0).parse(t).doc as LitePack;
    const requires = { engine: ">=3", gateway: ">=0.2.0" };
    const declared = writePack(original, ed.setField(read(original), ["requires"], requires));
    // After the workflow's last member, its stages.
    const end = "\n      ]\n    },\n";
    const at = original.lastIndexOf(end, original.indexOf('"quick-card"'));
    expect(at).toBeGreaterThan(0);
    const insertion =
      ',\n      "requires": {\n        "engine": ">=3",\n        "gateway": ">=0.2.0"\n      }';
    const cut = at + "\n      ]".length;
    expect(declared).toBe(original.slice(0, cut) + insertion + original.slice(cut));

    // One value of a declaration that is there changes in its place, and nothing else.
    const raised = ed.setField(read(declared), ["requires", "gateway"], ">=0.9.0");
    expect(writePack(declared, raised)).toBe(declared.replace('">=0.2.0"', '">=0.9.0"'));
    const gone = ed.setField(read(declared), ["requires"], undefined);
    expect(writePack(declared, gone)).toBe(original);
  });
});
