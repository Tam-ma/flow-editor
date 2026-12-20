import { MemoryHost } from "@flow-editor/ui";
import discover from "../../../packages/source-desktop/fixtures/flows/sample.repos.list/1.0.0.json?raw";
import sample from "../../../packages/source-desktop/fixtures/flows/sample.review/1.2.0.json?raw";
import pack100 from "../../../packages/source-lite/fixtures/packs/sample-pack/pack.json?raw";
import pack110 from "../../../packages/source-lite/fixtures/packs/sample-pack/pack-1.1.0.json?raw";
import pack111 from "../../../packages/source-lite/fixtures/packs/sample-pack/pack-1.1.1.json?raw";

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

/**
 * An in-memory host seeded with made-up flows: two of Desktop's, one of each format, and a Lite
 * pack whose newest version is not published.
 */
export function seededHost(): MemoryHost {
  return new MemoryHost({
    stepMs: 80,
    settings: { flows: MEMORY_FLOWS, checkouts: { desktop: MEMORY_CHECKOUT } },
    files: {
      [`${MEMORY_FLOWS}/flows.json`]: `${JSON.stringify(LAYOUT, null, 2)}\n`,
      [`${OLD}/sample.repos.list/1.0.0.json`]: discover,
      [`${OLD}/sample.review/1.2.0.json`]: sample,
      [`${PACK}/1.0.0.json`]: pack100,
      [`${PACK}/1.1.0.json`]: pack110,
      [`${PACK}/1.1.1.json`]: pack111,
    },
    published: [`${PACK}/1.0.0.json`, `${PACK}/1.1.0.json`],
  });
}
