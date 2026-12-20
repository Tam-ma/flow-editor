import { describe, expect, it } from "vitest";
import type { FlowEntry } from "../src/host.ts";
import { headOf, sourceOf } from "../src/sources.ts";
import { newest, versionState } from "../src/versions.ts";

const entry = (versions: Record<string, boolean | null>, ahead: string[] = []): FlowEntry => ({
  id: "sample.one",
  folder: "local",
  ahead,
  versions: Object.entries(versions).map(([version, published]) => ({
    version,
    published,
    path: `/f/local/sample.one/${version}.json`,
    file: `local/sample.one/${version}.json`,
  })),
});

describe("versionState", () => {
  it("measures a change from the newest published version, and holds it above them all", () => {
    const e = entry({ "1.0.0": true, "1.2.0": true, "1.10.0": true, "2.0.0": false }, ["1.11.0"]);
    expect(versionState(e, "2.0.0", true)).toEqual({
      published: false,
      base: "1.11.0",
      above: ["1.0.0", "1.2.0", "1.10.0", "1.11.0"],
    });
  });

  it("knows a version that is published but not in the checkout", () => {
    const e = entry({ "1.0.0": true }, ["1.0.1"]);
    expect(versionState(e, "1.0.1", true)).toEqual({ published: true, above: [] });
    expect(versionState(entry({}, ["1.0.0"]), "1.1.0", true)).toMatchObject({ base: "1.0.0" });
  });

  it("orders Lite's pre-releases before their release", () => {
    expect(newest(["2.0.0-rc.1", "1.9.0", "2.0.0-rc.10", "2.0.0-rc.9"])).toBe("2.0.0-rc.10");
    expect(newest(["2.0.0-rc.1", "2.0.0"])).toBe("2.0.0");
    const e = entry({ "1.0.0": true, "2.0.0-rc.1": true, "2.0.0-rc.2": false });
    expect(versionState(e, "2.0.0-rc.2", true)).toMatchObject({
      base: "2.0.0-rc.1",
      above: ["1.0.0", "2.0.0-rc.1"],
    });
    expect(versionState(e, "1.0.0", true).draft).toBe("2.0.0-rc.2");
  });

  it("says a published version is, and which newer one can still change", () => {
    const e = entry({ "1.0.0": true, "1.1.0": false });
    expect(versionState(e, "1.0.0", true)).toEqual({ published: true, above: [], draft: "1.1.0" });
    const all = entry({ "1.0.0": true, "1.1.0": true });
    expect(versionState(all, "1.0.0", true)).toEqual({ published: true, above: [] });
  });

  it("never takes unknown for new: it is null, and measured from the version before", () => {
    const e = entry({ "1.0.0": null, "1.1.0": null });
    expect(versionState(e, "1.1.0", false)).toEqual({
      published: null,
      base: "1.0.0",
      above: ["1.0.0"],
    });
    expect(versionState(e, "1.0.0", false).published).toBeNull();
    expect(versionState(undefined, "1.0.0", false).published).toBeNull();
  });

  it("takes an odd old version without failing", () => {
    expect(versionState(entry({ draft: false }), "draft", true).published).toBe(false);
    expect(newest(["draft", "1.9.0", "1.10.0"])).toBe("1.10.0");
    expect(newest([])).toBeUndefined();
  });
});

describe("what a file says it is", () => {
  it("reads a flow's and a pack's id and version, and nothing from broken text", () => {
    const flow = JSON.stringify({ id: "sample.one", version: "1.0.0", title: "One" });
    expect(headOf(sourceOf("desktop"), flow)).toMatchObject({ id: "sample.one", version: "1.0.0" });
    const pack = JSON.stringify({ pack_id: "sample-pack", version: "2.0.0", workflows: [{}, 3] });
    expect(headOf(sourceOf("lite"), `\ufeff${pack}`)).toMatchObject({
      id: "sample-pack",
      version: "2.0.0",
    });
    expect(headOf(sourceOf("lite"), "{").id).toBeUndefined();
    expect(sourceOf("lite").parts?.(JSON.parse(pack))).toEqual([
      { id: "#1", title: "", pointer: "/workflows/0" },
      { id: "#2", title: "", pointer: "/workflows/1" },
    ]);
  });
});
