import {
  callersOf,
  diffVersions,
  historyOf,
  type KnownFlow,
  leftBehind,
  releaseMatrix,
  rollback,
  updateRanges,
  type VersionFile,
} from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  pinnedCatalog as catalog,
  checkPackSet,
  type LitePack,
  liteAdapter,
  liteCatalog,
  parseLiteRelease,
  pinnedContract,
} from "../src/index.ts";
import { changed, packText, releaseText, stage, text, workflow } from "./helpers.ts";

const adapter = liteAdapter(0);
const versions = adapter.versions!;
const read = (t: string) => adapter.parse(t).doc as LitePack;
const file = (doc: LitePack, published = true): VersionFile<LitePack> => ({
  version: doc.version,
  published,
  doc,
});
const packs = Object.values(packText).map(read);
const files = packs.map((p, i) => file(p, i < 2));
const [v10, v11, v111] = packs as [LitePack, LitePack, LitePack];

/** What the version rules say of a new pack, but for what only its author can write. */
const found = (doc: LitePack) =>
  checkPackSet([doc], packs, catalog)
    .map((f) => f.code)
    .filter((c) => !c.startsWith("requires") && c !== "range-missing");

describe("the versions of a Lite pack", () => {
  it("have a history of the pack, and one of each playbook", () => {
    const pack = historyOf(versions, files, { catalog });
    expect(pack.map((r) => [r.version, r.published, r.took, r.needed])).toEqual([
      ["1.1.1", false, "patch", "patch"],
      ["1.1.0", true, "minor", "major"],
      ["1.0.0", true, undefined, undefined],
    ]);
    expect(pack[1]?.enough).toBe(false);
    expect(pack[0]?.note).toBe("paper-plane: Fold slowly");

    const card = historyOf(versions, files, { catalog, part: "quick-card" });
    expect(card.map((r) => [r.version, r.files, r.published])).toEqual([
      ["1.1.0", ["1.1.0", "1.1.1"], true],
      ["1.0.0", ["1.0.0"], true],
    ]);
    const plane = historyOf(versions, files, { catalog, part: "paper-plane" });
    expect(plane[0]).toMatchObject({ version: "1.1.1", note: "Fold slowly", published: false });
  });

  it("need an engine and a gateway, declared or worked out", () => {
    expect(versions.head(v111, catalog, "quick-card")?.needs).toEqual([
      { name: "engine", least: "1", declared: false },
      { name: "gateway", least: "0.1.0", declared: false },
    ]);
    const told = changed("1.1.1", (p) => {
      workflow(p, "quick-card").requires = { engine: ">=3", gateway: ">=0.2.0" };
    });
    expect(versions.head(told, catalog, "quick-card")?.needs).toEqual([
      { name: "engine", least: "3", declared: true },
      { name: "gateway", least: "0.2.0", declared: true },
    ]);
    // A pack needs what its playbooks do.
    expect(versions.head(told, catalog)?.needs.map((n) => n.least)).toEqual(["3", "0.2.0"]);
  });

  it("are compared playbook by playbook, or as a whole", () => {
    const one = diffVersions(versions, v11, v111, { catalog, part: "paper-plane" });
    expect(one.changes.map((c) => c.text)).toEqual(["Step fold: the text of template changed"]);
    expect(one.stamps).toEqual([
      "The version was 1.1.0 and is 1.1.1",
      'The note is now "Fold slowly"',
    ]);
    const all = diffVersions(versions, v11, v111, { catalog });
    expect(all.changes.map((c) => [c.part, c.text])).toEqual([
      ["paper-plane", "Step fold: the text of template changed"],
    ]);
    const first = diffVersions(versions, v10, v11, { catalog });
    expect(first.changes.filter((c) => c.about === "part").map((c) => [c.text, c.breaks])).toEqual([
      ["many-planes was removed", true],
      ["one-fold was removed", true],
      ["nested-boxes was removed", true],
    ]);
    expect(diffVersions(versions, v11, v10, { catalog, part: "one-fold" }).changes).toMatchObject([
      { text: "one-fold was added", breaks: false },
    ]);
  });

  it("say which way a stage goes, also when it ends the run", () => {
    const other = changed("1.1.1", (p) => {
      stage(p, "paper-plane", "stack").on_exhausted = "halt";
      stage(p, "paper-plane", "measure").on_pass = { goto: "fold" };
    });
    const d = diffVersions(versions, v111, read(text(other)), { catalog, part: "paper-plane" });
    expect(d.changes.filter((c) => c.about === "route").map((c) => c.text)).toEqual([
      "Step measure, on pass: goes to fold (it went to mark)",
      "Step stack, on exhausted: halts the run (it escalated)",
    ]);
  });

  it("mark what breaks, by tamma-brain's rules", () => {
    const other = changed("1.1.1", (p) => {
      const s = stage(p, "paper-plane", "mark");
      s.role = "tester";
      s.tier = "fast";
      s.requires = { documents: ["plan", "patch"] };
    });
    const d = diffVersions(versions, v111, read(text(other)), { catalog, part: "paper-plane" });
    expect(d.changes.map((c) => [c.breaks, c.text])).toEqual([
      [true, 'Step mark: role changed from "planner" to "tester"'],
      [false, 'Step mark: tier changed from "balanced" to "fast"'],
      [true, 'Step mark: requires.documents: added "patch"'],
      // What a tester may do by default, which no field of the pack says.
      [false, "stage 'mark' adds tool:run_lint"],
      [false, "stage 'mark' adds tool:run_tests"],
    ]);
    expect(d.bump).toBe("major");
  });

  it("go back as a new pack, raising only the playbooks that change", () => {
    const r = rollback(versions, files, { to: "1.1.0", catalog });
    expect(r.version).toBe("1.1.2");
    expect(r.doc.workflows.map((w) => [w.workflow_id, w.version, w.changelog])).toEqual([
      ["paper-plane", "1.1.2", "Goes back to 1.1.0"],
      ["quick-card", "1.1.0", undefined],
    ]);
    expect(found(r.doc)).toEqual([]);
  });

  it("give a playbook that comes back the version it had", () => {
    const r = rollback(versions, files, { to: "1.0.0", catalog });
    expect(r.version).toBe("2.0.0");
    const at = Object.fromEntries(r.doc.workflows.map((w) => [w.workflow_id, w.version]));
    expect(at).toMatchObject({ "many-planes": "1.0.0", "one-fold": "1.0.0" });
    expect(found(r.doc)).toEqual([]);
  });

  it("go back for one playbook, leaving the rest of the newest pack", () => {
    const newer = changed("1.1.1", (p) => {
      p.version = "1.1.2";
      Object.assign(workflow(p, "quick-card"), { version: "1.1.1", title: "New", changelog: "t" });
    });
    const all = [...files, file(read(text(newer)), false)];
    const r = rollback(versions, all, { to: "1.1.0", part: "paper-plane", catalog });
    expect(r.version).toBe("1.1.3");
    expect(r.doc.workflows.map((w) => [w.workflow_id, w.version])).toEqual([
      ["paper-plane", "1.1.2"],
      ["quick-card", "1.1.1"],
    ]);
    expect(r.doc.workflows[0]?.stages).toEqual(v11.workflows[0]?.stages);
    expect(() => rollback(versions, all, { to: "1.1.1", part: "paper-plane", catalog })).toThrow(
      "1.1.1 is what the newest version has already",
    );
  });

  it("keep the text of what comes back", () => {
    const r = rollback(versions, files, { to: "1.0.0", catalog });
    // The first pack writes a dot as an escape.
    expect(adapter.serialize(r.doc)).toContain("Sample prompt \\u00b7 write");
  });

  it("have callers inside the same pack only", () => {
    const pack = changed("1.0.0", (p) => {
      for (const s of stage(p, "many-planes", "share").spawn ?? []) s.version = "^1.0";
    });
    const known: KnownFlow = {
      source: "lite",
      folder: "lite",
      id: "sample-pack",
      versions,
      files: [file(read(text(pack)))],
    };
    const of = (part?: string) =>
      callersOf({ source: "lite", folder: "lite", id: "sample-pack", ...(part ? { part } : {}) }, [
        known,
        { ...known, id: "other-pack" },
      ]);
    const callers = of("one-fold");
    expect(callers.map((c) => [c.id, c.part, c.step, c.range, c.gets])).toEqual([
      ["sample-pack", "many-planes", "share", "^1.0", "1.0.0"],
      ["sample-pack", "many-planes", "share", "^1.0", "1.0.0"],
    ]);
    expect(leftBehind(callers[0]!, "2.0.0")).toBe(true);
    expect(of()).toEqual([]);

    const r = updateRanges(known, callers, "2.0.0", { catalog });
    const doc = r.doc as LitePack;
    expect(stage(doc, "many-planes", "share").spawn?.map((s) => s.version)).toEqual([
      "^2.0",
      "^2.0",
    ]);
    expect(workflow(doc, "many-planes")).toMatchObject({
      version: "1.0.1",
      changelog: "Calls one-fold 2.0.0",
    });
    expect(doc.version).toBe("1.0.1");
    expect(workflow(doc, "one-fold").version).toBe("1.0.0");
  });

  it("have the gateways that can run them, from the release manifests", () => {
    const releases = Object.entries(releaseText).map(([p, t]) => parseLiteRelease(p, t));
    const build = { gateway: "0.3.0", engine: 4 };
    const lite = liteCatalog({ ...pinnedContract, releases, build });
    const matrix = (part?: string, lite = liteCatalog({ ...pinnedContract, releases, build })) =>
      releaseMatrix(
        historyOf(versions, files, { catalog: lite, ...(part ? { part } : {}) }),
        versions.releases?.(lite) ?? null,
      );
    const m = matrix("paper-plane");
    if (!m.known) throw new Error("not known");
    expect(m.product).toBe("Lite gateway");
    expect(m.releases.map((r) => [r.version, r.building ?? false])).toEqual([
      ["0.1.0", false],
      ["0.2.0", false],
      ["0.3.0", true],
    ]);
    expect(m.rows.map((r) => [r.version, r.lowest, r.cells.at(-1)])).toEqual([
      // It says that it needs engine 2, which came with 0.2.0.
      ["1.1.1", "0.2.0", "runs"],
      ["1.1.0", "0.1.0", "runs"],
      ["1.0.0", "0.1.0", "runs"],
    ]);
    const pack = matrix();
    expect(pack.known && pack.rows.map((r) => r.cells[1])).toEqual(["runs", "runs", "runs"]);
    // Packs live in the flows repository now: a manifest lists none, and runs what it did.
    const bare = Object.entries(releaseText).map(([p, t]) =>
      parseLiteRelease(p, JSON.stringify({ ...JSON.parse(t), packs: [] })),
    );
    const empty = liteCatalog({ ...pinnedContract, releases: bare, build });
    expect(matrix("paper-plane", empty)).toEqual(m);
    expect(matrix(undefined, empty)).toEqual(pack);
  });
});
