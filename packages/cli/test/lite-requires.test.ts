// Engine and gateway requirements and release manifests, through --checkout.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ExecResult } from "../src/run.ts";
import {
  gateway as cargo,
  checkout,
  cli,
  isTool,
  manifest,
  originOf,
  put,
  read,
  sh,
  UP_TO_DATE,
} from "./lite-helpers.ts";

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

describe("tamma-brain's check of this build's manifest", () => {
  const stale = "the manifest for this gateway version is stale: run `release`";
  const go = (release: Partial<ExecResult>, files: Record<string, string> = {}, json = false) => {
    const { root, packs } = checkout();
    put(root, files);
    const answer = (c: Parameters<typeof isTool>[0]) =>
      isTool(c, "validate") ? { stdout: clean(samples) } : { stdout: "[]" };
    const argv = [...LITE, ...(json ? ["--json"] : []), "--checkout", root, packs];
    return cli(argv, root, answer, release);
  };

  it("passes when the manifest is this build's", () => {
    const r = go({ stdout: UP_TO_DATE });
    expect(r.code).toBe(0);
    const runs = r.calls.filter((c) => isTool(c, "release"));
    expect(runs.map((c) => c.args.slice(-2))).toEqual([["release", "--check"]]);
  });

  it("shows a manifest that is not: one that lists no packs, for example", () => {
    const empty = { [manifest("0.2.0")]: release("0.2.0", 3) };
    const r = go({ status: 1, stderr: `${stale}\n` }, empty);
    expect(r.code).toBe(1);
    expect(r.out).toContain(
      `${manifest("0.2.0")}: error [tamma-brain-flows release: release-stale] ${stale}`,
    );
    expect(r.out).toContain("3 definition(s), 1 error(s)");
    const report = JSON.parse(go({ status: 1, stderr: stale }, empty, true).out);
    expect(report.errors).toBe(1);
    expect(report.tammaBrain).toEqual([
      { check: "release", code: "release-stale", message: stale, pack: manifest("0.2.0") },
    ]);
  });

  it("fails when it did not run or said nothing", () => {
    for (const [name, answer] of Object.entries({
      "a usage error": { status: 2, stderr: "usage:" },
      "a usage error that says yes": { status: 2, stdout: UP_TO_DATE },
      killed: { status: null, stdout: UP_TO_DATE },
      "no cargo": { status: null, error: new Error("spawn cargo ENOENT") },
      "does not compile": { status: 101, stderr: "error: could not compile" },
      silent: { status: 0, stdout: "" },
      "another answer": { status: 0, stdout: "wrote deploy/lite/releases/0.2.0.json\n" },
      "failed without a word": { status: 1 },
    } as Record<string, Partial<ExecResult>>)) {
      const r = go(answer);
      expect(r.code, name).toBe(1);
      expect(r.out, name).toContain("tamma-brain-flows release did not run");
    }
  });

  it("is not asked of a checkout from before there were manifests", () => {
    const { root, packs } = checkout();
    const at = "schemas/flows/v1/lite-pack.schema.json";
    const schema = JSON.parse(readFileSync(join(root, at), "utf8"));
    delete schema.definitions.WorkflowDef.properties.requires;
    put(root, { [at]: JSON.stringify(schema) });
    rmSync(join(root, "deploy"), { recursive: true });
    const r = cli([...LITE, "--checkout", root, packs], root, (c) =>
      isTool(c, "validate") ? { stdout: clean(samples) } : { stdout: "[]" },
    );
    expect(r.calls.filter((c) => isTool(c, "release"))).toEqual([]);
    expect(r.code).toBe(0);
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

  it("include the checkout's own, whatever manifests it has", () => {
    for (const gone of [["0.2.0"], ["0.1.0", "0.2.0"]]) {
      const { root, packs } = checkout();
      for (const v of gone) rmSync(join(root, manifest(v)));
      const git = (...args: string[]) => sh("git", args, root);
      git("add", "-A");
      git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "gone");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      put(root, { [file]: next(">=3", ">=0.1.0") });
      const r = cli([...LITE, "--checkout", root, join(packs, "pack-1.1.2.json")], root, (c) =>
        isTool(c, "validate")
          ? { stdout: clean([...samples, "pack-1.1.2.json"]) }
          : { stdout: "[]" },
      );
      expect(r.out, gone.join()).toContain('"gateway": ">=0.2.0"} or higher');
      expect(r.code).toBe(1);
    }
  });

  it("cannot be worked out, and nothing passes, without the checkout's gateway version", () => {
    const r = go({ [file]: next(">=3", ">=0.2.0"), "Cargo.toml": "[workspace]\n" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Cargo.toml: error [release] ");
    expect(r.out).toContain("requires-unverified");
  });

  it("include the new one of this change", () => {
    const r = go({ [file]: next(">=3", ">=0.3.0"), ...cargo("0.3.0") });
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
