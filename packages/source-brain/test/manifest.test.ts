import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readReleaseManifest } from "../src/index.ts";
import { readBrainManifest } from "../src/node.ts";
import { checkoutDir } from "./helpers.ts";

const text = readFileSync(
  `${checkoutDir}/apps/tamma-elsa/flows/brain/release-manifest.json`,
  "utf8",
);
const why = (t: string) => {
  const r = readReleaseManifest(t);
  return "error" in r ? r.error : "";
};

describe("the release manifest", () => {
  it("is what a cell release ships", () => {
    const m = readBrainManifest(checkoutDir);
    expect(m).toMatchObject({ cell_version: "sample-cell@1.0.0", engine_version: 2 });
    expect(m.flows).toHaveLength(4);
    expect(m.flows[0]).toMatchObject({
      flow_id: "sample-build",
      version: "1.0.0",
      requires_engine: 1,
      pools: ["desktop"],
    });
  });

  it("keeps fields a later release may add", () => {
    const r = readReleaseManifest(text.replace('"flows"', '"commit": "abc", "flows"'));
    expect(r).toMatchObject({ manifest: { commit: "abc" } });
  });

  it.each([
    [
      "another format",
      text.replace('"manifest_version": 1', '"manifest_version": 2'),
      /manifest_version/,
    ],
    [
      "no flows",
      '{"manifest_version":1,"cell_version":"x","engine_version":1,"protocol_versions":[]}',
      /flows/,
    ],
    [
      "a version that is none",
      text.replace('"version": "1.1.0"', '"version": "1.1"'),
      /sample-build.*1\.1 /,
    ],
    ["a version twice", text.replace('"version": "1.1.0"', '"version": "1.0.0"'), /listed twice/],
    [
      "a flow its engine cannot run",
      text.replace('"requires_engine": 1', '"requires_engine": 3'),
      /engine 3/,
    ],
    ["a hash that is none", text.replace(/"sha256": "[0-9a-f]+"/, '"sha256": "x"'), /sha256/],
  ])("refuses one with %s", (_, t, reason) => {
    expect(why(t)).toMatch(reason);
  });
});
