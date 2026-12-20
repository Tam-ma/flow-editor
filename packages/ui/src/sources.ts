import type { ActionCatalog, SourceAdapter, SourceId } from "@flow-editor/core";
import { desktopAdapter, desktopCatalog } from "@flow-editor/source-desktop";

export interface SourceDef {
  id: SourceId;
  displayName: string;
  /** The repository its checkout is a clone of. */
  repo: string;
  /** Where its definitions live in the checkout, for the owner. */
  layout: string;
  available: boolean;
  // biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
  adapter?: SourceAdapter<any>;
  catalog?: ActionCatalog;
  /** Shown while the source builds against a stub of its contract. */
  stubNote?: string;
}

export const SOURCES: readonly SourceDef[] = [
  {
    id: "desktop",
    displayName: "Desktop",
    repo: "Tam-ma/tamma-desktop",
    layout: "crates/tamma-workflows/flows/<id>/<version>.json",
    available: true,
    adapter: desktopAdapter,
    catalog: desktopCatalog,
    stubNote:
      desktopCatalog.origin === "stub"
        ? "Stub contract: the Desktop action catalog and the format-2 schema are stubs until tamma-desktop #962 publishes them."
        : undefined,
  },
  {
    id: "lite",
    displayName: "Lite",
    repo: "Tam-ma/tamma-brain",
    layout: "crates/tamma-brain-core/packs/*/pack-*.json",
    available: false,
  },
  {
    id: "brain",
    displayName: "Brain",
    repo: "Tam-ma/tamma",
    layout: "apps/tamma-elsa",
    available: false,
  },
];
