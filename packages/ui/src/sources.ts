import type { ActionCatalog, ContractFile, SourceAdapter, SourceId } from "@flow-editor/core";
import { brainAdapter, pinnedCatalog as brainCatalog } from "@flow-editor/source-brain";
import {
  DESKTOP_CONTRACT_FILES,
  type DesktopDoc,
  desktopContract,
  raiseFlow,
} from "@flow-editor/source-desktop";
import {
  LITE_CONTRACT_FILES,
  type LitePack,
  liteAdapter,
  liteCheckoutContract,
  type PackHistory,
  raisePack,
} from "@flow-editor/source-lite";

/** What a source's definitions are checked against, as its product checkout has it. */
export interface SourceContract {
  /** The adapter for a file, or for one flow of it, by its place, when a file holds several. */
  // biome-ignore lint/suspicious/noExplicitAny: each source has its own document type
  adapter(part: number): SourceAdapter<any>;
  catalog: ActionCatalog;
  /** Names the bundled copies that stand in for files the checkout does not have. */
  stubNote?: string;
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

/** A document with the smallest versions its changes allow. */
export interface Raised {
  doc: unknown;
  version: string;
  /** What was raised, as `<id> <version>`: the file, and flows in it. */
  raised: string[];
  reasons: string[];
}

export interface SourceDef {
  id: SourceId;
  displayName: string;
  /** The repository its product checkout is a clone of. */
  repo: string;
  available: boolean;
  /** What a file is, and what it holds, in this source's words. */
  words: { file: string; part?: string };
  /** The contract files its checkout may have, by name. */
  contractFiles: readonly string[];
  /** The contract of a checkout, from those files as the host read them. */
  contract?: (files: readonly ContractFile[]) => SourceContract;
  /** What a file's document says it is. */
  head(doc: unknown): FileHead;
  /** The flows a file holds, when that is more than one. */
  parts?(doc: unknown): FilePart[];
  /** Whether its flows call flows of other files, by id. */
  callsFlows: boolean;
  /**
   * The document with the smallest versions its changes since `before` allow, above every version
   * in `taken`; null when it has them. `history` is its other versions, for a source whose files
   * hold several flows.
   */
  raise?(
    doc: unknown,
    before: unknown,
    catalog: ActionCatalog,
    taken: readonly string[],
    history: PackHistory,
  ): Raised | null;
}

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
const str = (v: unknown) => (typeof v === "string" ? v : undefined);

const head = (doc: unknown): FileHead => {
  const o = obj(doc);
  return { id: str(o?.id), version: str(o?.version), title: str(o?.title) };
};

export const SOURCES: readonly SourceDef[] = [
  {
    id: "desktop",
    displayName: "Desktop",
    repo: "Tam-ma/tamma-desktop",
    available: true,
    words: { file: "flow" },
    contractFiles: Object.values(DESKTOP_CONTRACT_FILES),
    contract(files) {
      const { adapter, ...rest } = desktopContract(files);
      return { adapter: () => adapter, ...rest };
    },
    head,
    callsFlows: true,
    raise: (doc, before, catalog, taken) =>
      raiseFlow(doc as DesktopDoc, before as DesktopDoc, catalog, taken),
  },
  {
    id: "lite",
    displayName: "Lite",
    repo: "Tam-ma/tamma-brain",
    available: true,
    words: { file: "pack", part: "playbook" },
    contractFiles: LITE_CONTRACT_FILES,
    contract(files) {
      const { catalog, errors, stubNote } = liteCheckoutContract(files);
      return {
        adapter: (part) => liteAdapter(part, catalog, errors),
        catalog,
        errors,
        ...(stubNote ? { stubNote } : {}),
      };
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
    raise: (doc, before, catalog, taken, history) =>
      raisePack(doc as LitePack, before as LitePack, catalog, taken, history),
  },
  {
    id: "brain",
    displayName: "Brain",
    repo: "Tam-ma/tamma",
    available: false,
    words: { file: "flow" },
    contractFiles: [],
    // Its flows are not opened yet, but they are read for the flows they call.
    contract: () => ({ adapter: () => brainAdapter, catalog: brainCatalog, errors: [] }),
    head,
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
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return undefined;
  }
}
