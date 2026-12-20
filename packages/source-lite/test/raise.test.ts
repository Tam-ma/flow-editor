import { describe, expect, it } from "vitest";
import {
  checkVersions,
  type LitePack,
  liteAdapter,
  liteVersions,
  pinnedCatalog,
  removeStage,
  setWorkflowField,
  validatePack,
} from "../src/index.ts";
import { packText } from "./helpers.ts";

const shipped = liteAdapter(0).parse(packText["1.1.1"]).doc as LitePack;
const file = (doc: LitePack, published = true) => ({ version: doc.version, published, doc });
const raise = (doc: LitePack, files = [file(shipped)]) =>
  liteVersions.raise(doc, { files, catalog: pinnedCatalog, taken: ["1.0.0", "1.1.0"] });
const versions = (doc: LitePack | undefined) =>
  Object.fromEntries((doc?.workflows ?? []).map((w) => [w.workflow_id, w.version]));
const codes = (doc: LitePack) =>
  checkVersions(doc, [shipped], pinnedCatalog)
    .map((f) => f.code)
    .filter((c) => c !== "changelog-missing" && !c.startsWith("requires"));

describe("raising a pack's versions", () => {
  it("raises the changed playbook and the pack, and no other playbook", () => {
    const first = shipped.workflows[0]!.workflow_id;
    const worded = setWorkflowField(shipped, first, ["title"], "Other words");
    const r = raise(worded)!;
    expect(r.version).toBe("1.1.2");
    expect(versions(r.doc)).toEqual({ ...versions(shipped), [first]: "1.1.2" });
    expect(codes(r.doc)).toEqual([]);
  });

  it("takes the largest bump of the playbooks for the pack", () => {
    const first = shipped.workflows[0]!;
    const stage = first.stages.at(-2)!.stage_id;
    const r = raise(removeStage(shipped, first.workflow_id, stage))!;
    expect(r.version).toBe("2.0.0");
    expect(versions(r.doc)[first.workflow_id]).toBe("2.0.0");
    expect(r.reasons.join()).toContain(stage);
    expect(codes(r.doc)).toEqual([]);
  });

  it("leaves versions that are enough, and gives an unchanged playbook its own back", () => {
    const first = shipped.workflows[0]!.workflow_id;
    const worded = setWorkflowField(shipped, first, ["title"], "Other words");
    expect(raise(raise(worded)!.doc)).toBeNull();
    const needless = setWorkflowField(shipped, first, ["version"], "3.0.0");
    const r = raise(needless)!;
    expect(versions(r.doc)).toEqual(versions(shipped));
    expect(r.version).toBe("1.1.2");
  });

  describe("with the pack's other versions", () => {
    const first = shipped.workflows[0]!.workflow_id;
    const last = shipped.workflows[1]!.workflow_id;
    const worded = (title: string, id = first) => setWorkflowField(shipped, id, ["title"], title);
    const among = (doc: LitePack, drafts: LitePack[], published: LitePack[] = [shipped]) =>
      raise(doc, [...published.map((p) => file(p)), ...drafts.map((d) => file(d, false))]);
    const at = (doc: LitePack, id: string, version: string) =>
      setWorkflowField(doc, id, ["version"], version);

    it("takes no playbook version another draft has for other content", () => {
      const theirs = { ...at(worded("Theirs"), first, "1.1.2"), version: "1.1.3" };
      expect(versions(among(worded("Mine"), [theirs])!.doc)[first]).toBe("1.1.3");
      // Also when it was raised to it before the other draft was.
      const mine = { ...at(worded("Mine"), first, "1.1.2"), version: "1.1.2" };
      const r = among(mine, [theirs])!;
      expect(versions(r.doc)[first]).toBe("1.1.3");
      expect(r.version).toBe("1.1.2");
      expect(r.reasons.join()).toContain("1.1.2");
    });

    it("keeps the version when the content is the same", () => {
      const same = { ...at(worded("Both"), first, "1.1.2"), version: "1.1.2" };
      expect(among(same, [{ ...same, version: "1.1.3" }])).toBeNull();
    });

    it("counts versions an older published pack had", () => {
      const older = { ...at(worded("Old"), first, "1.4.0"), version: "1.0.5" };
      expect(versions(among(worded("Mine"), [], [older, shipped])!.doc)[first]).toBe("1.4.1");
    });

    it("gives a playbook that comes back a version after its last", () => {
      const gone: LitePack = { ...shipped, workflows: [shipped.workflows[1]!] };
      const back = worded("Back again");
      const r = raise(back, [file({ ...shipped, version: "1.1.0" }), file(gone)])!;
      expect(versions(r.doc)).toEqual({ [first]: "1.1.2", [last]: versions(shipped)[last] });
    });
  });

  it("goes on from a pre-release, as Lite orders them", () => {
    const rc = { ...shipped, version: "2.0.0-rc.1" };
    const worded = setWorkflowField(rc, rc.workflows[0]!.workflow_id, ["title"], "Other words");
    expect(raise(worded, [file(shipped), file(rc)])?.version).toBe("2.0.1");
    const above = liteVersions.raise(
      setWorkflowField(shipped, shipped.workflows[0]!.workflow_id, ["title"], "Other words"),
      { files: [file(shipped)], catalog: pinnedCatalog, taken: ["1.1.2-rc.1"] },
    );
    expect(above?.version).toBe("1.1.2");
  });
});

describe("the version rules, with a draft in the checkout that is not published", () => {
  const first = shipped.workflows[0]!.workflow_id;
  const worded = (words: string) => setWorkflowField(shipped, first, ["title"], words);
  const draft = raise(worded("Other words"))!.doc;
  const ctx = {
    catalog: pinnedCatalog,
    shipped: packText["1.1.1"],
    published: [shipped],
    unpublished: [draft],
  };
  const rules = ["needless-bump", "bump-too-small", "workflow-version-reused", "duplicate"];
  const found = (doc: LitePack) => {
    const text = `${JSON.stringify(doc, null, 2)}\n`;
    const whole = validatePack(text, ctx).map((i) => i.message.split(":")[0]!);
    const one = liteAdapter(0).checkVersion!(doc, shipped, ctx).map(
      (i) => i.message.split(":")[0]!,
    );
    return [whole, one].map((all) => all.filter((c) => rules.includes(c)));
  };

  it("say what raising says of a version after it", () => {
    const back = raise(shipped, [file(shipped), file(draft, false)])!.doc;
    // The draft has a version of the playbook that the old words come after.
    expect(versions(back)[first]).not.toBe(versions(shipped)[first]);
    expect(found(back)).toEqual([[], []]);
  });

  it("find the draft's version of a playbook with other content", () => {
    const other = { ...worded("Yet other words"), version: "1.1.3" } as LitePack;
    const clash = setWorkflowField(other, first, ["version"], versions(draft)[first]);
    for (const codes of found(clash)) expect(codes).toContain("workflow-version-reused");
  });
});
