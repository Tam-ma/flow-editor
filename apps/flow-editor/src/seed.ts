import { MemoryHost } from "@flow-editor/ui";
import discover from "../../../packages/source-desktop/fixtures/flows/sample.repos.list/1.0.0.json?raw";
import sample from "../../../packages/source-desktop/fixtures/flows/sample.review/1.2.0.json?raw";

/** The checkout the in-memory host pretends to have. */
export const MEMORY_CHECKOUT = "/memory/tamma-desktop";
const FLOWS = `${MEMORY_CHECKOUT}/crates/tamma-workflows/flows`;

/** An in-memory host seeded with the two made-up sample flows, one of each format. */
export function seededHost(): MemoryHost {
  return new MemoryHost({
    stepMs: 80,
    settings: { checkouts: { desktop: MEMORY_CHECKOUT } },
    files: {
      [`${FLOWS}/sample.repos.list/1.0.0.json`]: discover,
      [`${FLOWS}/sample.review/1.2.0.json`]: sample,
    },
  });
}
