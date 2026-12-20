import type { MemoryHostSeed } from "../src/memoryHost.ts";

/** The tamma checkout the in-memory host pretends to have: Brain's schema and catalog, made up. */
export const TAMMA = "/memory/tamma";

type Read = (file: string) => string;

/**
 * Made-up Brain flows with a history, in the flows checkout at `root`, and the tooling they are
 * checked against. `read` gives a file under `packages/source-brain/fixtures`. The newest version
 * of `sample-build` is not published.
 */
export function brainSeed(
  root: string,
  read: Read,
): Required<Pick<MemoryHostSeed, "files" | "published">> {
  const tooling = ["schema/brain-flow.schema.json", "catalog/activity-catalog.json"].map(
    (f) => `apps/tamma-elsa/flows/brain/${f}`,
  );
  const flows = ["sample-build/1.0.0", "sample-build/1.1.0", "sample-check/1.0.0"];
  const at = (flow: string) => `${root}/brain/${flow}.json`;
  return {
    files: {
      ...Object.fromEntries(tooling.map((f) => [`${TAMMA}/${f}`, read(`checkout/${f}`)])),
      ...Object.fromEntries(flows.map((f) => [at(f), read(`flows/${f}.json`)])),
    },
    published: [at("sample-build/1.0.0"), at("sample-check/1.0.0")],
  };
}
