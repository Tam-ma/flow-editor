import { describe, expect, it } from "vitest";
import { reachOf } from "../src/publish/ProgressView.tsx";
import {
  type PublishProgress,
  readProgress,
  type Use,
  type VersionProgress,
  type Where,
} from "../src/publish/progress.ts";

const NOTE = "Its servers run an older image that does not read the store.";

/** A `flows.json` of made-up targets, as `main` of the flows repository has it. */
const index = (targets: Record<string, object>) => ({
  index: { text: JSON.stringify({ layout_version: 2, targets }) },
});
const target = (more: object) => ({ sources: ["x"], bucket: "b", ...more });

const readBy = (folder: string, answer: unknown): Use => {
  const v = {
    folder,
    id: "sample-pack",
    version: "1.0.0",
    file: `${folder}/sample-pack/1.0.0.json`,
  };
  return readProgress([v], answer, new Map()).versions[0]!.use;
};

describe("whether a product reads what is deployed to it", () => {
  it("is what flows.json on main says of its target", () => {
    const answer = index({
      lite: target({ read_by_product: true, note: null }),
      brain: target({ read_by_product: false, note: NOTE }),
      desktop: target({ read_by_product: false, note: NOTE }),
    });
    expect(readBy("lite", answer)).toEqual({ reads: true, note: null });
    expect(readBy("brain", answer)).toEqual({ reads: false, note: NOTE });
    // Both folders of Desktop are its target.
    expect(readBy("local", answer)).toEqual({ reads: false, note: NOTE });
    expect(readBy("shared", answer)).toEqual({ reads: false, note: NOTE });
  });

  it("is the small table of today when a target does not say yet", () => {
    const answer = index({ lite: target({}), brain: target({}), desktop: target({}) });
    expect(readBy("lite", answer)).toEqual({ reads: true, note: null });
    expect(readBy("brain", answer)).toEqual({ reads: false, note: null });
    expect(readBy("local", answer)).toEqual({ reads: false, note: null });
  });

  it("is not known when flows.json cannot be read, or says it in another way", () => {
    const unknown = { reads: null, note: null };
    expect(readBy("lite", {})).toEqual(unknown);
    expect(readBy("lite", { index: null })).toEqual(unknown);
    expect(readBy("lite", { index: { text: "{ not json" } })).toEqual(unknown);
    expect(readBy("lite", index({}))).toEqual(unknown);
    for (const odd of [
      { read_by_product: "yes", note: null },
      { read_by_product: null, note: null },
      // The note is a sentence exactly when the product does not read it.
      { read_by_product: false, note: null },
      { read_by_product: false, note: " " },
      { read_by_product: true, note: NOTE },
    ]) {
      expect(readBy("lite", index({ lite: target(odd) })), JSON.stringify(odd)).toEqual(unknown);
    }
  });
});

const IN_USE: Where = { at: "active" };

const progress = (
  ...versions: [product: string, where: Where, use: Use, merged?: boolean][]
): PublishProgress => ({
  pull: null,
  others: [],
  settled: true,
  versions: versions.map(
    ([product, where, use, merged = true], i): VersionProgress => ({
      folder: product === "desktop" ? "local" : product,
      id: `flow-${i}`,
      version: "1.2.0",
      file: `${product}/flow-${i}/1.2.0.json`,
      product,
      use,
      merged,
      channels: [
        { channel: "staging", where, active: "1.2.0", last: null },
        { channel: "production", where, active: "1.2.0", last: null },
      ],
    }),
  ),
});

describe("what is said once it is deployed", () => {
  it("says live, with the version, only for a product that reads it", () => {
    const reach = reachOf(progress(["lite", IN_USE, { reads: true, note: null }]), true);
    expect(reach.is).toBe("live");
    expect(reach.says).toContain("1.2.0");
  });

  it("says published, and neither waiting nor wrong, when the product does not read it yet", () => {
    const brain = reachOf(progress(["brain", IN_USE, { reads: false, note: NOTE }]), true);
    expect(brain).toMatchObject({ is: "published", says: "Published." });
    expect(brain.why).toBe("Brain's servers don't use it yet.");
    // The sentence of flows.json is only for Details.
    expect(brain.note).toBe(NOTE);
    const desktop = reachOf(progress(["desktop", IN_USE, { reads: false, note: null }]), true);
    expect(desktop).toMatchObject({ is: "published", says: "Published." });
    expect(desktop.why).toBe("The Desktop app doesn't use it yet.");
    expect(desktop.note).toBeUndefined();
  });

  it("says that it cannot tell when nothing says whether the product reads it", () => {
    const reach = reachOf(progress(["lite", IN_USE, { reads: null, note: null }]), true);
    expect(reach.is).toBe("published-unknown");
    expect(reach.says).toBe("Published.");
    expect(reach.why).toMatch(/can't tell whether Lite uses it yet/);
  });

  it("says live for all of them only when each product reads its own", () => {
    const both = progress(
      ["lite", IN_USE, { reads: true, note: null }],
      ["brain", IN_USE, { reads: false, note: NOTE }],
    );
    const reach = reachOf(both, true);
    expect(reach.is).toBe("published");
    expect(reach.why).toBe("Brain's servers don't use it yet.");
    const lite = progress(
      ["lite", IN_USE, { reads: true, note: null }],
      ["lite", IN_USE, { reads: true, note: null }],
    );
    expect(reachOf(lite, true).is).toBe("live");
  });

  it("says published once it is on main, for a product that has no deploy to read it", () => {
    // Desktop and Brain have no deploy of their own: nothing says it is deployed.
    const none: Where = { at: "unknown", why: "there is no deploy run of it" };
    const reach = reachOf(progress(["desktop", none, { reads: false, note: NOTE }]), true);
    expect(reach).toMatchObject({ is: "published", says: "Published." });
    expect(reach.why).toBe("The Desktop app doesn't use it yet.");
    // Not merged yet, it is not published.
    const open: Where = { at: "not-there", why: "it is not merged yet" };
    const before = reachOf(progress(["brain", open, { reads: false, note: NOTE }, false]), false);
    expect(before.is).toBe("waiting");
  });

  it("goes on saying what holds it before it is deployed", () => {
    const deploying: Where = { at: "deploying", why: "the deploy is running" };
    const reach = reachOf(progress(["brain", deploying, { reads: false, note: NOTE }]), true);
    expect(reach.is).toBe("going");
    const failed: Where = { at: "failed", why: "the deploy failed", run: 4 };
    expect(reachOf(progress(["lite", failed, { reads: true, note: null }]), true).is).toBe(
      "failed",
    );
  });
});
