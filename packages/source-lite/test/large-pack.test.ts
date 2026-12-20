import { diffVersions, historyOf, rollback, type VersionFile } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { pinnedCatalog as catalog, type LitePack, liteVersions as versions } from "../src/index.ts";
import { pack } from "./helpers.ts";

/**
 * A playbook is found by its id without a look through all the others, so a pack with four times
 * the playbooks takes four times the work, not sixteen. The work is counted, as how often an id
 * or the stages of a playbook are read: that is the same on every machine, and a time is not.
 */
const COUNT = 1000;
let reads = 0;

const counted = <T extends object>(w: T, keys: readonly (keyof T)[]): T => {
  for (const key of keys) {
    const value = w[key];
    Object.defineProperty(w, key, {
      enumerable: true,
      configurable: true,
      get: () => {
        reads++;
        return value;
      },
    });
  }
  return w;
};

function large(count: number, version: string, changed: number): LitePack {
  const { workflows, ...rest } = pack("1.1.1");
  const of = workflows[1]!;
  return {
    ...rest,
    version,
    workflows: Array.from({ length: count }, (_, i) =>
      counted(
        {
          ...structuredClone(of),
          workflow_id: `card-${i}`,
          ...(i < changed ? { version: "1.1.1", title: `Card ${i}`, changelog: "Titles" } : {}),
        },
        ["workflow_id", "stages"],
      ),
    ),
  };
}

const file = (doc: LitePack): VersionFile<LitePack> => ({
  version: doc.version,
  published: true,
  doc,
});

/** How often a playbook is read when `work` gets two versions of a pack, all of them new objects. */
function readsOf(count: number, work: (a: LitePack, b: LitePack) => unknown): number {
  const a = large(count, "1.0.0", 0);
  const b = large(count, "1.0.1", count / 50);
  reads = 0;
  work(a, b);
  return reads;
}

describe("a pack of 1,000 playbooks takes four times the work of one of 250", () => {
  const works: Record<string, (a: LitePack, b: LitePack) => unknown> = {
    "to compare two versions": (a, b) => diffVersions(versions, a, b, { catalog }),
    "to give the history": (a, b) => historyOf(versions, [file(a), file(b)], { catalog }),
    "to go back": (a, b) => rollback(versions, [file(a), file(b)], { to: "1.0.0", catalog }),
  };
  for (const [name, work] of Object.entries(works)) {
    it(name, { timeout: 30_000 }, () => {
      const start = performance.now();
      const few = readsOf(COUNT / 4, work);
      const many = readsOf(COUNT, work);
      expect(few).toBeGreaterThan(COUNT / 4);
      expect(many / few).toBeLessThan(5);
      // Only for work that is not counted above: it takes a tenth of a second or so.
      expect(performance.now() - start).toBeLessThan(10_000);
    });
  }

  it("and finds what changed", () => {
    const d = diffVersions(versions, large(COUNT, "1.0.0", 0), large(COUNT, "1.0.1", 20), {
      catalog,
    });
    expect(d.changes).toHaveLength(20);
  });
});
