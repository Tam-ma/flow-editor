import { diffVersions, historyOf, rollback, type VersionFile } from "@flow-editor/core";
import { expect, it } from "vitest";
import { pinnedCatalog as catalog, type LitePack, liteVersions as versions } from "../src/index.ts";
import { pack } from "./helpers.ts";

/**
 * A pack of 1,000 playbooks. Each is found by its id without a look through all the others, and
 * one that did not change costs next to nothing; before, one comparison took 640 ms.
 */
const COUNT = 1000;

function large(version: string, changed: number): LitePack {
  const { workflows, ...rest } = pack("1.1.1");
  const of = workflows[1]!;
  return {
    ...rest,
    version,
    workflows: Array.from({ length: COUNT }, (_, i) => ({
      ...structuredClone(of),
      workflow_id: `card-${i}`,
      ...(i < changed ? { version: "1.1.1", title: `Card ${i}`, changelog: "Titles" } : {}),
    })),
  };
}

/** The best of a few runs: how long the work takes, and not what else the machine does. */
function quickest(work: (round: number) => unknown): number {
  return Math.min(
    ...Array.from({ length: 5 }, (_, round) => {
      const start = performance.now();
      work(round);
      return performance.now() - start;
    }),
  );
}

// Other objects each time, so that nothing that is remembered of one helps.
const rounds = Array.from({ length: 5 }, () => ({ a: large("1.0.0", 0), b: large("1.0.1", 20) }));
const file = (doc: LitePack): VersionFile<LitePack> => ({
  version: doc.version,
  published: true,
  doc,
});

it("compares two versions of a large pack within its budget", () => {
  const took = quickest((i) => {
    const { a, b } = rounds[i]!;
    const d = diffVersions(versions, a, b, { catalog });
    expect(d.changes).toHaveLength(20);
  });
  expect(took).toBeLessThan(250);
});

it("gives the history and a rollback of a large pack within their budget", () => {
  const history = quickest((i) => {
    const files = [file(rounds[i]!.a), file(rounds[i]!.b)];
    historyOf(versions, files, { catalog });
  });
  expect(history).toBeLessThan(250);
  const back = quickest((i) => {
    const files = [file(rounds[i]!.a), file(rounds[i]!.b)];
    rollback(versions, files, { to: "1.0.0", catalog });
  });
  expect(back).toBeLessThan(400);
});
