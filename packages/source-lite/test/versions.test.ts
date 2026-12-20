import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  checkVersions,
  liteAdapter,
  liteCatalog,
  packBump,
  packFindings,
  pinnedContract,
  type VersionFinding,
  validatePack,
} from "../src/index.ts";
import { buildVersion, versionCases } from "./agreement/version-cases.ts";
import { changed, pack, packText, text } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);
const pinned = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../fixtures/agreement/tamma-versions.json", import.meta.url)),
    "utf8",
  ),
) as { commit: string; cases: Record<string, VersionFinding[]> };

/**
 * A finding as both tools must agree on it. tamma-brain lists a pack's reasons in hash order, so
 * a pack-level message is compared by its versions and bumps; a reused workflow version is named
 * against whichever file tamma-brain reads last, so only its workflow is compared.
 */
function comparable(f: VersionFinding): string {
  if (f.code === "workflow-version-reused") return `${f.code} ${f.workflow}`;
  const message =
    f.code === "bump-too-small" && f.workflow === undefined
      ? f.message.replace(/ \(.*\), got /, " (…), got ")
      : f.message;
  return `${f.code} ${f.pack} ${f.workflow ?? "-"} ${message}`;
}

describe("agreement with tamma-brain-flows versions", () => {
  it("has tamma-brain's answer for every case, from the pinned commit", () => {
    expect(pinned.commit).toBe(pinnedContract.commit);
    expect(Object.keys(pinned.cases)).toEqual(versionCases.map((c) => c.name));
  });

  const history = [pack("1.0.0"), pack("1.1.0")];
  for (const c of versionCases) {
    it(c.name, () => {
      const ours = checkVersions(buildVersion(c), history, catalog).map(comparable).sort();
      expect(ours).toEqual((pinned.cases[c.name] ?? []).map(comparable).sort());
    });
  }
});

describe("the bump each change needs", () => {
  it("lists each workflow's bump and the pack's", () => {
    const r = packBump(pack("1.1.0"), pack("1.1.1"), catalog);
    expect(r).toEqual({ bump: "patch", reasons: ["paper-plane: behaviour or wording changed"] });
    const card = packFindings(pack("1.1.0"), pack("1.1.1"), catalog, [], "quick-card");
    expect(card).toEqual([]);
  });

  it("is major when a workflow is removed, minor when one is added", () => {
    const removed = changed("1.1.1", (p) => {
      p.workflows.pop();
    });
    expect(packBump(pack("1.1.1"), removed, catalog).bump).toBe("major");
    expect(packBump(removed, pack("1.1.1"), catalog).bump).toBe("minor");
  });

  it("is the workflow's bump through the adapter, for the versions panel", () => {
    const adapter = liteAdapter("paper-plane");
    expect(adapter.requiredBump?.(pack("1.1.0"), pack("1.1.1"), catalog)).toEqual({
      bump: "patch",
      reasons: ["behaviour or wording changed"],
    });
  });
});

describe("version rules in validation", () => {
  it("check a workflow against the shipped pack", () => {
    const head = text(
      changed("1.1.1", (p) => {
        p.workflows[0]!.version = "1.1.0";
      }),
    );
    const r = validateText(liteAdapter("paper-plane"), head, {
      catalog,
      shipped: packText["1.1.0"],
    });
    // The pack itself moved by the patch it needs.
    expect(r.issues.map((i) => [i.code, i.pointer, i.message.split(":")[0]])).toEqual([
      ["version-bump", "/workflows/0/version", "workflow-version-reused"],
      ["version-bump", "/workflows/0/version", "bump-too-small"],
    ]);
  });

  it("hold for the shipped patch, but for what it requires", () => {
    const issues = validatePack(packText["1.1.1"], { catalog, shipped: packText["1.1.0"] });
    expect(issues.map((i) => [i.code, i.pointer, i.message.split(":")[0]])).toEqual([
      ["engine-too-low", "/workflows/0/requires", "requires-missing"],
    ]);
  });

  it("report the pack's own findings once across its workflows", () => {
    const head = text(
      changed("1.1.1", (p) => {
        p.version = "1.0.9";
      }),
    );
    const issues = validatePack(head, { catalog }, { history: [pack("1.0.0"), pack("1.1.0")] });
    expect(issues.filter((i) => i.message.startsWith("older-than-published"))).toHaveLength(1);
  });

  it("ask a range of each spawn in a new version", () => {
    const head = changed("1.0.0", (p) => {
      p.version = "1.0.1";
      for (const w of p.workflows) {
        if (w.workflow_id === "many-planes") {
          w.version = "1.0.1";
          w.title = "Changed";
          w.changelog = "Changed";
          w.requires = { engine: ">=3", gateway: ">=0.2.0" };
        }
      }
    });
    const issues = validatePack(text(head), { catalog, shipped: packText["1.0.0"] });
    expect(issues.map((i) => [i.code, i.pointer])).toEqual([
      ["unsatisfied-range", "/workflows/2/stages/1/spawn/0"],
      ["unsatisfied-range", "/workflows/2/stages/1/spawn/1"],
      ["unsatisfied-range", "/workflows/4/stages/1/spawn/0"],
    ]);
  });
});
