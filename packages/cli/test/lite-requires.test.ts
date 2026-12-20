// Engine and gateway requirements and release manifests, through --checkout.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkout, cli, isTool, manifest, originOf, put, read } from "./lite-helpers.ts";

const LITE = ["validate", "--source", "lite"];
const samples = ["pack-1.1.0.json", "pack-1.1.1.json", "pack.json"];
const clean = (names: string[]) =>
  JSON.stringify(names.map((n) => ({ origin: originOf(n), issues: [] })));
const release = (gateway: string, engine: number) =>
  `${JSON.stringify({ schema: "tamma.lite-release.v1", gateway, engine, packs: [] }, null, 2)}\n`;

/** sample-pack@1.1.2, whose paper-plane is new and requires this. */
function next(engine: string, gateway: string): string {
  const p = JSON.parse(read("pack-1.1.1.json"));
  p.version = "1.1.2";
  Object.assign(p.workflows[0], {
    version: "1.1.2",
    changelog: "Says what it needs",
    requires: { engine, gateway },
  });
  return `${JSON.stringify(p, null, 2)}\n`;
}

describe("tamma-brain's findings on release manifests", () => {
  it("are passed on, with the manifest's path", () => {
    const { root, packs } = checkout();
    const codes = ["release-mutated", "release-removed", "release-unexpected"];
    const answer = (workflow: unknown) =>
      cli([...LITE, "--checkout", root, packs], root, (c) =>
        isTool(c, "validate")
          ? { stdout: clean(samples) }
          : {
              status: 1,
              stdout: JSON.stringify(
                codes.map((code) => ({
                  code,
                  pack: manifest("0.1.0"),
                  message: "this gateway version is released",
                  ...(workflow === undefined ? {} : { workflow }),
                })),
              ),
            },
      );
    for (const workflow of [undefined, null, ""]) {
      const r = answer(workflow);
      expect(r.code).toBe(1);
      for (const code of codes) {
        expect(r.out).toContain(
          `${manifest("0.1.0")}: error [tamma-brain-flows versions: ${code}] this gateway version is released`,
        );
      }
      expect(r.out).not.toContain("(workflow");
      expect(r.out).toContain("3 definition(s), 3 error(s)");
    }
  });
});

describe("the gateways a new version is held to", () => {
  const go = (files: Record<string, string>) => {
    const { root, packs } = checkout();
    put(root, files);
    return cli([...LITE, "--checkout", root, join(packs, "pack-1.1.2.json")], root, (c) =>
      isTool(c, "validate") ? { stdout: clean([...samples, "pack-1.1.2.json"]) } : { stdout: "[]" },
    );
  };
  const file = originOf("pack-1.1.2.json");

  it("are the released ones", () => {
    expect(go({ [file]: next(">=3", ">=0.2.0") }).out).toContain("1 definition(s), 0 error(s)");
    const low = go({ [file]: next(">=3", ">=0.1.0") });
    expect(low.out).toContain("requires-too-low");
    expect(low.code).toBe(1);
  });

  it("are not changed by a manifest edited or added by hand", () => {
    const r = go({
      [file]: next(">=3", ">=0.1.0"),
      [manifest("0.1.0")]: release("0.1.0", 3),
      [manifest("0.1.5")]: release("0.1.5", 3),
    });
    expect(r.out).toContain('"gateway": ">=0.2.0"} or higher');
  });

  it("include the new one of this change", () => {
    const r = go({
      [file]: next(">=3", ">=0.3.0"),
      [manifest("0.3.0")]: release("0.3.0", 3),
    });
    expect(r.out).toContain("1 definition(s), 0 error(s)");
    expect(go({ [file]: next(">=3", ">=0.3.0") }).out).toContain("needs-newer-engine");
  });

  it("are reported when a manifest cannot be read, and tamma-brain still runs", () => {
    const r = go({ [file]: next(">=3", ">=0.2.0"), [manifest("0.2.0")]: "{" });
    expect(r.out).toContain(`${manifest("0.2.0")}: error [release] `);
    expect(r.calls.some((c) => isTool(c, "versions"))).toBe(true);
    expect(r.code).toBe(1);
  });
});
