import { describe, expect, it } from "vitest";
import {
  checkVersions,
  type LitePack,
  liteAdapter,
  pinnedCatalog,
  raisePack,
  removeStage,
  setWorkflowField,
} from "../src/index.ts";
import { packText } from "./helpers.ts";

const shipped = liteAdapter(0).parse(packText["1.1.1"]).doc as LitePack;
const raise = (doc: LitePack, taken = ["1.0.0", "1.1.0", "1.1.1"]) =>
  raisePack(doc, shipped, pinnedCatalog, taken);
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
});
