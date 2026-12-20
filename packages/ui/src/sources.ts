import type { ActionCatalog, ContractFile, SourceAdapter, SourceId } from "@flow-editor/core";
import { DESKTOP_CONTRACT_FILES, desktopContract } from "@flow-editor/source-desktop";

/** What a source's definitions are checked against, as its checkout has it. */
export interface SourceContract {
  // biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
  adapter: SourceAdapter<any>;
  catalog: ActionCatalog;
  /** Names the bundled copies that stand in for files the checkout does not have. */
  stubNote?: string;
  /** The contract files in the checkout that cannot be used, and why. */
  errors: { file: string; message: string }[];
}

export interface SourceDef {
  id: SourceId;
  displayName: string;
  /** The repository its checkout is a clone of. */
  repo: string;
  /** Where its definitions live in the checkout, for the owner. */
  layout: string;
  available: boolean;
  /** The contract files its checkout may have, by name. */
  contractFiles: readonly string[];
  /** The contract of a checkout, from those files as the host read them. */
  contract?: (files: readonly ContractFile[]) => SourceContract;
}

export const SOURCES: readonly SourceDef[] = [
  {
    id: "desktop",
    displayName: "Desktop",
    repo: "Tam-ma/tamma-desktop",
    layout: "crates/tamma-workflows/flows/<id>/<version>.json",
    available: true,
    contractFiles: Object.values(DESKTOP_CONTRACT_FILES),
    contract: desktopContract,
  },
  {
    id: "lite",
    displayName: "Lite",
    repo: "Tam-ma/tamma-brain",
    layout: "crates/tamma-brain-core/packs/*/pack-*.json",
    available: false,
    contractFiles: [],
  },
  {
    id: "brain",
    displayName: "Brain",
    repo: "Tam-ma/tamma",
    layout: "apps/tamma-elsa",
    available: false,
    contractFiles: [],
  },
];
