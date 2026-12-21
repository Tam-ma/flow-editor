import {
  type ActionCatalog,
  type ContractFile,
  type OwnCopy,
  readValue,
  type SourceAdapter,
  type SourceId,
} from "@flow-editor/core";
import {
  BRAIN_CATALOG_PATH,
  BRAIN_CONTRACT_FILES,
  BRAIN_SCHEMA_PATH,
  brainCheckoutContract,
  pinnedContract as brainPinned,
  createBrainAdapter,
  flowTag,
} from "@flow-editor/source-brain";
import {
  DESKTOP_CONTRACT_FILES,
  desktopCatalog,
  desktopContract,
  desktopSchemas,
} from "@flow-editor/source-desktop";
import {
  LITE_CATALOG_PATH,
  LITE_CONTRACT_FILES,
  LITE_SCHEMA_PATH,
  liteAdapter,
  liteCheckoutContract,
  pinnedContract as litePinned,
} from "@flow-editor/source-lite";

/** What a source's definitions are checked against, as its product checkout has it. */
export interface SourceContract {
  /** The adapter for a file, or for one flow of it, by its place, when a file holds several. */
  // biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
  adapter(part: number): SourceAdapter<any>;
  catalog: ActionCatalog;
  /** The files the product's folder does not have, for which the editor's own copies are used. */
  ownCopies: OwnCopy[];
  /** No folder of the product is chosen: every file is the editor's own copy. */
  noFolder?: boolean;
  /**
   * The folder of the product that was chosen cannot be opened now, and why: every file is the
   * editor's own copy until it can.
   */
  lost?: string;
  /** The contract files in the checkout that cannot be used, and why. */
  errors: { file: string; message: string }[];
}

/** What a file says it is. */
export interface FileHead {
  id?: string;
  version?: string;
  title?: string;
}

/** A flow inside a file that holds several: a playbook of a Lite pack. */
export interface FilePart {
  id: string;
  title: string;
  /** Where it is in the file's JSON. */
  pointer: string;
}

export interface SourceDef {
  id: SourceId;
  displayName: string;
  /** The repository its product checkout is a clone of. */
  repo: string;
  /** What a file is, and what it holds, in this source's words. */
  words: { file: string; part?: string };
  /** The contract files its checkout may have, by name. */
  contractFiles: readonly string[];
  /**
   * The editor's own copies of some of them, under the same names: what the checks use where the
   * checkout has no such file, or none can be read.
   */
  bundled: readonly ContractFile[];
  /** Those of them that a document is written by: the schema of its format, and the catalog. */
  judgedBy: { schemas(doc: unknown): string[]; catalog: string };
  /**
   * Whether the checks take the bundled schema and catalog together, when the checkout lacks
   * either one (Lite, Brain), rather than each file where it is (Desktop).
   */
  bundledTogether: boolean;
  /** The contract of a checkout, from those files as the host read them. */
  contract?: (files: readonly ContractFile[]) => SourceContract;
  /** What a file's document says it is. */
  head(doc: unknown): FileHead;
  /** The flows a file holds, when that is more than one. */
  parts?(doc: unknown): FilePart[];
  /** Whether its flows call flows of other files, by id. */
  callsFlows: boolean;
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

const head = (doc: unknown): FileHead => {
  const o = obj(doc);
  return { id: str(o?.id), version: str(o?.version), title: str(o?.title) };
};

/** Bundled values, as the files of a checkout would hold them. */
const copies = (all: Record<string, unknown>): ContractFile[] =>
  Object.entries(all).map(([name, value]) => ({
    state: "present",
    name,
    text: JSON.stringify(value),
  }));

export const SOURCES: readonly SourceDef[] = [
  {
    id: "desktop",
    displayName: "Desktop",
    repo: "Tam-ma/tamma-desktop",
    words: { file: "flow" },
    contractFiles: Object.values(DESKTOP_CONTRACT_FILES),
    bundled: copies({
      [DESKTOP_CONTRACT_FILES.schemaV1]: desktopSchemas.v1,
      [DESKTOP_CONTRACT_FILES.schemaV2]: desktopSchemas.v2,
      [DESKTOP_CONTRACT_FILES.catalog]: desktopCatalog,
    }),
    judgedBy: {
      schemas: (doc) => [
        obj(doc)?.format === undefined
          ? DESKTOP_CONTRACT_FILES.schemaV1
          : DESKTOP_CONTRACT_FILES.schemaV2,
      ],
      catalog: DESKTOP_CONTRACT_FILES.catalog,
    },
    bundledTogether: false,
    contract(files) {
      const { adapter, ...rest } = desktopContract(files);
      return { adapter: () => adapter, ...rest };
    },
    head,
    callsFlows: true,
  },
  {
    id: "lite",
    displayName: "Lite",
    repo: "Tam-ma/tamma-brain",
    words: { file: "pack", part: "playbook" },
    contractFiles: LITE_CONTRACT_FILES,
    bundled: copies({
      [LITE_SCHEMA_PATH]: litePinned.schema,
      [LITE_CATALOG_PATH]: litePinned.catalog,
    }),
    judgedBy: { schemas: () => [LITE_SCHEMA_PATH], catalog: LITE_CATALOG_PATH },
    bundledTogether: true,
    contract(files) {
      const { catalog, errors, ownCopies } = liteCheckoutContract(files);
      return { adapter: (part) => liteAdapter(part, catalog, errors), catalog, errors, ownCopies };
    },
    head(doc) {
      const o = obj(doc);
      return { id: str(o?.pack_id), version: str(o?.version) };
    },
    parts(doc) {
      const all = obj(doc)?.workflows;
      return (Array.isArray(all) ? all : []).map((w, i) => ({
        id: str(obj(w)?.workflow_id) ?? `#${i + 1}`,
        title: str(obj(w)?.title) ?? "",
        pointer: `/workflows/${i}`,
      }));
    },
    // A pack's playbooks start only each other, which its own checks cover.
    callsFlows: false,
  },
  {
    id: "brain",
    displayName: "Brain",
    repo: "Tam-ma/tamma",
    words: { file: "flow" },
    contractFiles: BRAIN_CONTRACT_FILES,
    bundled: copies({
      [BRAIN_SCHEMA_PATH]: brainPinned.schema,
      [BRAIN_CATALOG_PATH]: brainPinned.catalog,
    }),
    judgedBy: { schemas: () => [BRAIN_SCHEMA_PATH], catalog: BRAIN_CATALOG_PATH },
    bundledTogether: true,
    contract(files) {
      const contract = brainCheckoutContract(files);
      const adapter = createBrainAdapter(contract.catalog, contract.errors);
      return { adapter: () => adapter, ...contract };
    },
    head: (doc) => ({ ...flowTag(doc), title: str(obj(doc)?.name) }),
    callsFlows: true,
  },
];

export const sourceOf = (id: SourceId): SourceDef => SOURCES.find((s) => s.id === id)!;

/** What the text of a file says it is; nothing when it does not parse. */
export function headOf(source: SourceDef, text: string): FileHead {
  return source.head(parsed(text));
}

/** The value of a file's text, or undefined. */
export function parsed(text: string): unknown {
  try {
    return readValue(text);
  } catch {
    return undefined;
  }
}
