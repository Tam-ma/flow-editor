import { type GitHubSeed, MemoryHost } from "@flow-editor/ui";
import brainCatalog from "../../../packages/source-brain/fixtures/checkout/apps/tamma-elsa/flows/brain/catalog/activity-catalog.json?raw";
import brainSchema from "../../../packages/source-brain/fixtures/checkout/apps/tamma-elsa/flows/brain/schema/brain-flow.schema.json?raw";
import brainBuild100 from "../../../packages/source-brain/fixtures/flows/sample-build/1.0.0.json?raw";
import brainBuild from "../../../packages/source-brain/fixtures/flows/sample-build/1.1.0.json?raw";
import brainCheck from "../../../packages/source-brain/fixtures/flows/sample-check/1.0.0.json?raw";
import desktopCatalog from "../../../packages/source-desktop/contract/action-catalog.stub.json?raw";
import desktopV2 from "../../../packages/source-desktop/contract/flow-definition.v2.stub.schema.json?raw";
import desktopV1 from "../../../packages/source-desktop/contract/shared-flow.schema.v1.json?raw";
import discover from "../../../packages/source-desktop/fixtures/flows/sample.repos.list/1.0.0.json?raw";
import sample from "../../../packages/source-desktop/fixtures/flows/sample.review/1.2.0.json?raw";
import pack100 from "../../../packages/source-lite/fixtures/packs/sample-pack/pack.json?raw";
import pack110 from "../../../packages/source-lite/fixtures/packs/sample-pack/pack-1.1.0.json?raw";
import pack111 from "../../../packages/source-lite/fixtures/packs/sample-pack/pack-1.1.1.json?raw";

import { brainSeed, TAMMA } from "../../../packages/ui/fixtures/brain.ts";
import { VERSIONS_ROOT, versionsSeed } from "../../../packages/ui/fixtures/versions.ts";

/** The product checkout the in-memory host pretends to have, with Desktop's old folder. */
export const MEMORY_CHECKOUT = "/memory/tamma-desktop";
const OLD = `${MEMORY_CHECKOUT}/crates/tamma-workflows/flows`;
/** The flows checkout it pretends to have: Lite packs, and nothing for Desktop yet. */
export const MEMORY_FLOWS = "/memory/flows";
const PACK = `${MEMORY_FLOWS}/lite/sample-pack`;

const LAYOUT = {
  layout_version: 1,
  sources: {
    shared: { path: "shared", tooling: null },
    local: { path: "local", tooling: null },
    brain: { path: "brain", tooling: null },
    lite: { path: "lite", tooling: null },
  },
};

const BRAIN: Record<string, string> = {
  "flows/sample-build/1.0.0.json": brainBuild100,
  "flows/sample-build/1.1.0.json": brainBuild,
  "flows/sample-check/1.0.0.json": brainCheck,
  "checkout/apps/tamma-elsa/flows/brain/schema/brain-flow.schema.json": brainSchema,
  "checkout/apps/tamma-elsa/flows/brain/catalog/activity-catalog.json": brainCatalog,
};

/**
 * An in-memory host seeded with made-up flows: two of Desktop's, one of each format, a Lite pack
 * whose newest version is not published, and two of Brain's, one of which starts the other.
 */
export function seededHost(): MemoryHost {
  const brain = brainSeed(MEMORY_FLOWS, (file) => BRAIN[file] ?? "");
  return new MemoryHost({
    stepMs: 80,
    settings: { flows: MEMORY_FLOWS, checkouts: { desktop: MEMORY_CHECKOUT, brain: TAMMA } },
    files: {
      [`${MEMORY_FLOWS}/flows.json`]: `${JSON.stringify(LAYOUT, null, 2)}\n`,
      [`${OLD}/sample.repos.list/1.0.0.json`]: discover,
      [`${OLD}/sample.review/1.2.0.json`]: sample,
      [`${PACK}/1.0.0.json`]: pack100,
      [`${PACK}/1.1.0.json`]: pack110,
      [`${PACK}/1.1.1.json`]: pack111,
      ...brain.files,
    },
    published: [`${PACK}/1.0.0.json`, `${PACK}/1.1.0.json`, ...(brain.published ?? [])],
  });
}

/**
 * The same made-up flows in the app's own copy from GitHub, in one of the states that copy can be
 * in. Developer folders stay unset so the window uses the app's own copy and fetched rules.
 */
export function githubHost(state: GitHubSeed): MemoryHost {
  const brain = brainSeed(MEMORY_FLOWS, (file) => BRAIN[file] ?? "");
  return new MemoryHost({
    stepMs: 80,
    github: state,
    settings: { checkouts: {} },
    copyRoot: MEMORY_FLOWS,
    copyContracts: { desktop: MEMORY_CHECKOUT, brain: TAMMA },
    files: {
      // Desktop's rules, as fetched: made-up, like the rest.
      [`${OLD}/shared-flow.schema.json`]: desktopV1,
      [`${OLD}/flow-definition.v2.schema.json`]: desktopV2,
      [`${OLD}/flow-catalog.v1.json`]: JSON.stringify({
        ...JSON.parse(desktopCatalog),
        definitionFormat: 2,
      }),
      [`${MEMORY_FLOWS}/flows.json`]: `${JSON.stringify(LAYOUT, null, 2)}\n`,
      [`${MEMORY_FLOWS}/local/sample.repos.list/1.0.0.json`]: discover,
      [`${MEMORY_FLOWS}/shared/sample.review/1.2.0.json`]: sample,
      [`${PACK}/1.0.0.json`]: pack100,
      [`${PACK}/1.1.0.json`]: pack110,
      [`${PACK}/1.1.1.json`]: pack111,
      ...brain.files,
    },
    published: [
      `${MEMORY_FLOWS}/local/sample.repos.list/1.0.0.json`,
      `${MEMORY_FLOWS}/shared/sample.review/1.2.0.json`,
      `${PACK}/1.0.0.json`,
      `${PACK}/1.1.0.json`,
      ...(brain.published ?? []),
    ],
  });
}

/** An in-memory host with made-up flows that have a history, and call each other. */
export function versionsHost(): MemoryHost {
  const { files, published } = versionsSeed(brainBuild);
  return new MemoryHost({
    settings: { flows: VERSIONS_ROOT, checkouts: {} },
    files,
    published,
  });
}

/** An in-memory host where nothing is chosen yet, as the app starts the first time. */
export const emptyHost = (): MemoryHost => new MemoryHost();
