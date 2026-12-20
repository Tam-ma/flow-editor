import type { ContractFile, SourceId } from "@flow-editor/core";
import type { RunnerHost } from "@flow-editor/runner";

/** One version of a flow, as a file in the source's checkout. */
export interface FlowVersionFile {
  version: string;
  path: string;
  /** The path from the checkout's root, with `/`. */
  file: string;
  /** On the checkout's origin/main, so it never changes; null when nobody can say. */
  published: boolean | null;
}

/** A flow in a checkout, with every version kept, oldest first. */
export interface FlowEntry {
  id: string;
  /** The folder of `flows.json` it is in (`shared`, `local`, …); null in an old folder. */
  folder: string | null;
  versions: FlowVersionFile[];
  /** Versions on origin/main that the checkout does not have. */
  ahead: string[];
}

/** Where a source's flows are. */
export interface FlowsPlace {
  /** The checkout's root, as a write names it. */
  checkout: string;
  /** The flows checkout, or the source's old folder in its product checkout. */
  kind: "flows" | "old";
  /** The folders the flows are in, from the root. The first takes a new flow. */
  folders: string[];
  /** Their names in `flows.json`, in the same order; none for an old folder. */
  names: string[];
}

/** A source's flows, as its checkout has them. */
export interface Listing {
  place: FlowsPlace;
  /** Whether it is known what is published, and if not, why. */
  published: { known: boolean; why: string | null };
  flows: FlowEntry[];
  /** What is wrong with the checkout itself. */
  problems: string[];
}

/** Which side panels are open. */
export interface Panels {
  sidebar: boolean;
  inspector: boolean;
}

/** What a folder is chosen as: the one flows checkout, or a source's product checkout. */
export type CheckoutOf = SourceId | "flows";

export interface Settings {
  /** The flows checkout: the repository with every source's flows. */
  flows?: string;
  /** Each source's product checkout: its schema, catalog and runner, and its old flows folder. */
  checkouts: Partial<Record<SourceId, string>>;
  /** Both are open until one is closed. */
  panels?: Panels;
}

export interface ImportedFile {
  name: string;
  text: string;
}

/** Why a host call failed: the Tauri host's `flows::ErrorKind`, kebab-case. */
export type HostErrorKind =
  | "not-a-checkout"
  | "checkout-changed"
  | "invalid"
  | "missing"
  | "exists"
  | "published"
  | "published-unknown"
  | "outside"
  | "busy"
  | "no-runner"
  | "io";

export class HostError extends Error {
  constructor(
    readonly kind: HostErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "HostError";
  }
}

/**
 * A write that makes a new file (never replacing one), or replaces a file whole. A published
 * version is never written. `replace` is refused while nobody can say what is published;
 * `replace-unchecked` is the owner, told so, going ahead.
 */
export type WriteMode = "create" | "replace" | "replace-unchecked";

/**
 * What the views need from the machine. The app gives a Tauri host (Rust commands); tests,
 * Playwright and `vite dev` give the in-memory one. The host owns the checkouts: the views name
 * a definition by source, id and version, never by path, and every read and write stays inside the
 * folder of the source's flows. Failures are {@link HostError}s.
 */
export interface Host {
  readonly kind: "memory" | "tauri";
  /** Runs flows, where their source has a runner. */
  readonly runner: RunnerHost;
  /** The settings; the checkouts kept in them are the ones in use. */
  loadSettings(): Promise<Settings>;
  /** The folder as that checkout would be kept, if it is one; changes nothing. */
  checkCheckout(what: CheckoutOf, folder: string): Promise<string>;
  /** Makes the folder the flows checkout, or a source's product checkout; the settings as kept. */
  setCheckout(what: CheckoutOf, folder: string): Promise<Settings>;
  /** Keeps which side panels are open in the settings. */
  savePanels(panels: Panels): Promise<void>;
  /** The contract files (schemas and catalog, by fixed names) of the source's product checkout. */
  readContract(source: SourceId): Promise<ContractFile[]>;
  /** The source's flows, where they are, and what is published. */
  listFlows(source: SourceId): Promise<Listing>;
  /** Where a flow version is, or would be; a new flow goes in `folder` of `flows.json`. */
  flowPath(
    source: SourceId,
    id: string,
    version: string,
    folder?: string,
  ): Promise<FlowVersionFile>;
  /** A flow version's text exactly as stored (BOM and line endings included). */
  readFlow(source: SourceId, id: string, version: string): Promise<string>;
  /**
   * Writes a flow version's text byte for byte, creating its folder; returns its path.
   * `checkout` is the root the flow was opened from: the host refuses the write when the
   * source's flows are in another one now. The host still makes the path.
   */
  writeFlow(
    source: SourceId,
    checkout: string,
    id: string,
    version: string,
    text: string,
    mode: WriteMode,
    folder?: string,
  ): Promise<string>;
  /** Asks for a folder; null when the owner cancels. */
  pickFolder(): Promise<string | null>;
  /** Asks for a definition file to import; null when cancelled. */
  importFile(): Promise<ImportedFile | null>;
  /** Asks where to export a definition and writes it; the path, or null when cancelled. */
  exportFile(suggestedName: string, text: string): Promise<string | null>;
}

/** A failure's message, for a note. */
export const failure = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Orders semver strings; anything else sorts after, by text. */
export function compareSemver(a: string, b: string): number {
  const pa = /^(\d+)\.(\d+)\.(\d+)$/.exec(a);
  const pb = /^(\d+)\.(\d+)\.(\d+)$/.exec(b);
  if (!pa || !pb) return pa ? -1 : pb ? 1 : a.localeCompare(b);
  for (let i = 1; i <= 3; i++) {
    const d = Number(pa[i]) - Number(pb[i]);
    if (d !== 0) return d;
  }
  return 0;
}
