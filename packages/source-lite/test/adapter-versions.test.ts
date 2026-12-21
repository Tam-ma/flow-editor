import {
  callersOf,
  diffVersions,
  earlierOf,
  historyOf,
  type KnownFlow,
  leftBehind,
  releaseMatrix,
  rollback,
  type VersionFile,
  withRanges,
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
const releases = Object.entries(releaseText).map(([p, t]) => parseLiteRelease(p, t));
const build = { gateway: "0.3.0", engine: 4 };
/** With the release manifests, and what the checkout builds: what `requires` is worked out from. */
const full = liteCatalog({ ...pinnedContract, releases, build });
const [v10, v11, v111] = packs as [LitePack, LitePack, LitePack];

/** What the version rules say of a new pack among the others there are, published or not. */
const found = (doc: LitePack, drafts: LitePack[] = [v111]) =>
  checkPackSet([doc, ...drafts], [v10, v11], full)
    .filter((f) => f.file === 0)
    .map((f) => `${f.code}: ${f.message}`);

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
    const r = rollback(versions, files, { to: "1.1.0", catalog: full });
    expect(r.version).toBe("1.1.2");
    expect(r.doc.workflows.map((w) => [w.workflow_id, w.version, w.changelog])).toEqual([
      ["paper-plane", "1.1.2", "Goes back to 1.1.0"],
      ["quick-card", "1.1.0", undefined],
    ]);
    // The new one says what it needs, as a new version has to.
    expect(r.doc.workflows[0]?.requires).toEqual({ engine: ">=3", gateway: ">=0.2.0" });
    expect(r.doc.workflows[1]).not.toHaveProperty("requires");
    expect(r.problems).toEqual([]);
    expect(found(r.doc)).toEqual([]);
  });

  it("give a playbook that comes back the version it had, or the next when it has to change", () => {
    const r = rollback(versions, files, { to: "1.0.0", catalog: full });
    expect(r.version).toBe("2.0.0");
    const at = Object.fromEntries(r.doc.workflows.map((w) => [w.workflow_id, w.version]));
    // Two of them started playbooks without a range, which no new version may.
    expect(at).toMatchObject({
      "one-fold": "1.0.0",
      "many-planes": "1.0.1",
      "nested-boxes": "1.0.1",
    });
    expect(stage(r.doc, "many-planes", "share").spawn?.map((s) => s.version)).toEqual([
      "^1.0",
      "^1.0",
    ]);
    expect(r.problems).toEqual([]);
    expect(found(r.doc)).toEqual([]);
  });

  it("go back with ranges that take the playbooks as they are now", () => {
    const ranged = read(
      text(
        changed("1.0.0", (p) => {
          for (const s of stage(p, "many-planes", "share").spawn ?? []) s.version = "^1.0";
          p.workflows = p.workflows.filter((w) => w.workflow_id !== "nested-boxes");
        }),
      ),
    );
    const later = read(
      text({
        ...structuredClone(ranged),
        version: "2.0.0",
        workflows: [
          {
            ...structuredClone(workflow(ranged, "one-fold")),
            version: "2.0.0",
            title: "Another",
            changelog: "Another title",
          },
        ],
      }),
    );
    const r = rollback(versions, [file(ranged), file(later)], { to: "1.0.0", catalog: full });
    expect(workflow(r.doc, "one-fold").version).toBe("2.0.1");
    expect(stage(r.doc, "many-planes", "share").spawn?.map((s) => s.version)).toEqual([
      "^2.0",
      "^2.0",
    ]);
    expect(checkPackSet([r.doc], [ranged, later], full)).toEqual([]);
  });

  it("say what a person has to choose, before anything is made", () => {
    // Without what the checkout builds, nobody can say which gateway has an engine.
    const bare = liteCatalog({ ...pinnedContract, releases, build: undefined });
    const r = rollback(versions, files, { to: "1.1.0", catalog: bare });
    expect(r.problems?.join()).toContain("paper-plane: a new version declares requires");
    const other = read(
      text(
        changed("1.0.0", (p) => {
          stage(p, "many-planes", "share").spawn![0]!.workflow_id = "elsewhere";
        }),
      ),
    );
    const lost = rollback(versions, [file(other), file(v11)], { to: "1.0.0", catalog: full });
    expect(lost.problems).toEqual([expect.stringContaining("spawns 'elsewhere' without")]);
  });

  it("take no version that an open draft has for other content", () => {
    const one = rollback(versions, files, { to: "1.0.0", catalog: full });
    const draft = { ...file(one.doc, false), unsaved: true };
    const two = rollback(versions, [draft, ...files], { to: "1.1.0", catalog: full });
    const name = (d: LitePack) => d.workflows.map((w) => `${w.workflow_id}@${w.version}`);
    expect(name(two.doc)).not.toEqual(expect.arrayContaining(["paper-plane@2.0.0"]));
    expect(found(two.doc, [v111, one.doc])).toEqual([]);
    expect(found(one.doc, [v111, two.doc])).toEqual([]);
  });

  it("go back for one playbook, leaving the rest of the newest pack", () => {
    const newer = changed("1.1.1", (p) => {
      p.version = "1.1.2";
      Object.assign(workflow(p, "quick-card"), { version: "1.1.1", title: "New", changelog: "t" });
    });
    const all = [...files, file(read(text(newer)), false)];
    const r = rollback(versions, all, { to: "1.1.0", part: "paper-plane", catalog: full });
    expect(r.version).toBe("1.1.3");
    // The other one is not published and does not say what it needs, as a new pack has to.
    expect(r.doc.workflows.map((w) => [w.workflow_id, w.version, w.changelog])).toEqual([
      ["paper-plane", "1.1.2", "Goes back to 1.1.0"],
      ["quick-card", "1.1.2", "Says which engine and gateway it needs"],
    ]);
    expect(found(r.doc, [v111, read(text(newer))])).toEqual([]);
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
  });

  it("get a version and a note of their own when their ranges follow in an open pack", () => {
    const first = read(
      text(
        changed("1.0.0", (p) => {
          for (const s of stage(p, "many-planes", "share").spawn ?? []) s.version = "^1.0";
          p.workflows = p.workflows.filter((w) => w.workflow_id !== "nested-boxes");
        }),
      ),
    );
    // The child has its next version already; its callers do not take it yet.
    const open = read(
      text({
        ...structuredClone(first),
        version: "1.0.1",
        workflows: structuredClone(first.workflows).map((w) =>
          w.workflow_id === "one-fold"
            ? {
                ...w,
                version: "2.0.0",
                title: "Another",
                changelog: "Another title",
                requires: { engine: ">=3", gateway: ">=0.2.0" },
              }
            : w,
        ),
      }),
    );
    const calls = versions.calls(open).filter((c) => c.flow === "one-fold");
    const edited = withRanges(versions, open, "sample-pack", calls, "2.0.0");
    const r = versions.amend!(edited, {
      files: [file(first)],
      catalog: full,
      note: "Calls one-fold 2.0.0",
    });
    expect(workflow(r.doc, "many-planes")).toMatchObject({
      version: "1.0.1",
      changelog: "Calls one-fold 2.0.0",
    });
    expect(stage(r.doc, "many-planes", "share").spawn?.[0]?.version).toBe("^2.0");
    // What was there already stays: the child's version and note, and the pack's version.
    expect(workflow(r.doc, "one-fold")).toEqual(workflow(open, "one-fold"));
    expect(r.doc.version).toBe("1.0.1");
    expect(checkPackSet([r.doc], [first], full)).toEqual([]);
  });

  it("change a range only where the call still is", () => {
    const at = versions.calls(v10)[0]!;
    const other = changed("1.0.0", (p) => {
      p.workflows.shift();
    });
    expect(() => versions.withRange(other, at, "^2.0")).toThrow("does not spawn");
  });

  it("count up to Lite's own limit", () => {
    const big = "4294967296.0.0";
    expect(versions.reads(big)).toBe(true);
    expect(versions.nextVersion(big, "major", [big])).toBe("4294967297.0.0");
    expect(versions.nextVersion("1.0.0", "patch", ["1.0.1-rc.1", big])).toBe("4294967296.0.1");
    expect(versions.nextVersion("18446744073709551615.0.0", "major", [])).toBeNull();
  });

  it("measure a playbook that comes back from the last version it had, as the rules do", () => {
    const of = (version: string, change: (p: LitePack) => void) =>
      read(text(changed("1.1.1", (p) => Object.assign(p, { version }) && change(p))));
    const drop = (p: LitePack) => {
      p.workflows = p.workflows.filter((w) => w.workflow_id !== "paper-plane");
    };
    const gone = of("2.0.0", drop);
    const back = of("2.1.0", (p) => {
      const w = workflow(p, "paper-plane");
      w.stages = w.stages.filter((s) => s.stage_id !== "measure");
      w.version = "1.2.0";
    });
    const all = [file(v111), file(gone), file(back, false)];
    const rows = historyOf(versions, all, { catalog });
    const [row] = rows;
    expect(row).toMatchObject({ took: "minor", needed: "major", enough: false });
    const codes = checkPackSet([back], [v111, gone], catalog).map((f) => f.code);
    expect(codes).toContain("bump-too-small");
    const shown = liteAdapter(0, catalog).validateWhole?.(text(back), {
      catalog,
      shipped: text(gone),
      published: [v111, gone],
    });
    expect(shown?.map((i) => i.detail).join()).toContain("needs a major bump");
    const d = diffVersions(versions, gone, back, {
      catalog,
      earlier: earlierOf<LitePack>(rows, rows[1]!),
    });
    expect(d.bump).toBe("major");
    expect(d.reasons).toEqual(row?.reasons);
    // And what is offered instead is enough.
    const raised = versions.raise(back, { files: all.slice(0, 2), catalog })!;
    expect([raised.version, workflow(raised.doc, "paper-plane").version]).toEqual([
      "3.0.0",
      "2.0.0",
    ]);
  });

  it("show a playbook version that two packs have with other content as two", () => {
    const other = read(
      text(
        changed("1.1.1", (p) => {
          p.version = "1.1.2";
          workflow(p, "quick-card").title = "Another title";
        }),
      ),
    );
    const all = [...files, file(other, false)];
    const rows = historyOf(versions, all, { catalog, part: "quick-card" });
    expect(rows.map((r) => [r.version, r.files, r.reused, r.enough])).toEqual([
      ["1.1.0", ["1.1.2"], "1.1.0", false],
      ["1.1.0", ["1.1.0", "1.1.1"], undefined, rows[1]?.enough],
      ["1.0.0", ["1.0.0"], undefined, undefined],
    ]);
    const codes = checkPackSet([other], packs, catalog).map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(["workflow-version-reused", "bump-too-small"]));
  });

  describe("need what is sure only when they say it right", () => {
    const needs = (requires: unknown, of = full) =>
      versions.head(
        changed("1.1.1", (p) => {
          Object.assign(workflow(p, "quick-card"), { requires });
        }),
        of,
        "quick-card",
      )?.needs;

    it("and not when they say too little", () => {
      expect(needs({ engine: ">=1", gateway: ">=0.1.0" })).toEqual([
        {
          name: "engine",
          least: "3",
          declared: true,
          doubt: expect.stringContaining("It says engine 1, but what it uses needs engine 3"),
        },
        {
          name: "gateway",
          least: "0.2.0",
          declared: true,
          doubt: expect.stringContaining("It says gateway 0.1.0, but what it uses needs 0.2.0"),
        },
      ]);
    });

    it("and not when one of them cannot be read", () => {
      const both = needs({ engine: ">=50", gateway: "soon" })!;
      expect(both[0]).toEqual({ name: "engine", least: "50", declared: true });
      expect(both[1]?.doubt).toBe(
        'The gateway it asks for is written "soon", which cannot be read',
      );
      const all = [{ version: "1.0.0", needs: both }];
      const m = releaseMatrix(all, versions.releases?.(full) ?? null);
      expect(m.known && m.rows[0]?.cells).toEqual(["no", "no", "no"]);
    });

    it("and not while nobody can say which gateway has an engine", () => {
      const bare = liteCatalog({ ...pinnedContract, releases, build: undefined });
      expect(needs(undefined, bare)?.[1]).toEqual({
        name: "gateway",
        least: null,
        declared: false,
      });
      const rows = historyOf(versions, files, { catalog: bare });
      const m = releaseMatrix(rows, versions.releases?.(bare) ?? null);
      expect(m.known && m.rows.flatMap((r) => r.cells)).not.toContain("runs");
    });
  });

  it("have the gateways that can run them, from the release manifests", () => {
    const matrix = (part?: string, of = full) =>
      releaseMatrix(
        historyOf(versions, files, { catalog: of, ...(part ? { part } : {}) }),
        versions.releases?.(of) ?? null,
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
