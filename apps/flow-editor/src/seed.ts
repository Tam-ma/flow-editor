import { MemoryHost } from "@flow-editor/ui";
import discover from "../../../packages/source-desktop/fixtures/flows/project.repos.discover/1.0.0.json?raw";
import sample from "../../../packages/source-desktop/fixtures/flows/project.review.sample/1.2.0.json?raw";

/** The checkout the in-memory host pretends to have. */
export const MEMORY_CHECKOUT = "/memory/tamma-desktop";
const FLOWS = `${MEMORY_CHECKOUT}/crates/tamma-workflows/flows`;

/** An in-memory host seeded with the #947 definition and the format-2 sample. */
export function seededHost(): MemoryHost {
  return new MemoryHost({
    settings: { checkouts: { desktop: MEMORY_CHECKOUT } },
    files: {
      [`${FLOWS}/project.repos.discover/1.0.0.json`]: discover,
      [`${FLOWS}/project.review.sample/1.2.0.json`]: sample,
      [`${FLOWS}/flow-catalog.v1.json`]: "{}\n",
    },
  });
}
