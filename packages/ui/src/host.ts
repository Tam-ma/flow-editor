import type { ContractFile, SourceId } from "@flow-editor/core";
import type { RunnerHost } from "@flow-editor/runner";

/** One version of a flow, as a file in the source's checkout. */
export interface FlowVersionFile {
  version: string;
  path: string;
}

/** A flow in a checkout, with every version kept, oldest first. */
export interface FlowEntry {
  id: string;
  versions: FlowVersionFile[];
}

/** Which side panels are open. */
export interface Panels {
  sidebar: boolean;
  inspector: boolean;
}

export interface Settings {
  /** Each source's checkout folder: its root, as the host names it. */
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

/** A write that makes a new file (never replacing one), or replaces a file whole. */
export type WriteMode = "create" | "replace";

/**
 * What the views need from the machine. The app gives a Tauri host (Rust commands); tests,
 * Playwright and `vite dev` give the in-memory one. The host owns each source's checkout: the
 * views name a definition by source, id and version, never by path, and every read and write
 * stays inside the checkout. Failures are {@link HostError}s.
 */
export interface Host {
  readonly kind: "memory" | "tauri";
  /** Runs flows, where their source has a runner. */
  readonly runner: RunnerHost;
  /** The settings; each kept checkout that still is one becomes its source's checkout. */
  loadSettings(): Promise<Settings>;
  /** The folder as the source's checkout would be kept, if it is one; changes nothing. */
  checkCheckout(source: SourceId, folder: string): Promise<string>;
  /** Makes the folder the source's checkout, if it is one; the settings as kept. */
  setCheckout(source: SourceId, folder: string): Promise<Settings>;
  /** Keeps which side panels are open in the settings. */
  savePanels(panels: Panels): Promise<void>;
  /** The source's contract files (its schemas and catalog, by fixed names), read-only. */
  readContract(source: SourceId): Promise<ContractFile[]>;
  /** The flows of the source's checkout. */
  listFlows(source: SourceId): Promise<FlowEntry[]>;
  /** Where a flow version lives in the checkout (the file may not exist yet). */
  flowPath(source: SourceId, id: string, version: string): Promise<string>;
  /** A flow version's text exactly as stored (BOM and line endings included). */
  readFlow(source: SourceId, id: string, version: string): Promise<string>;
  /**
   * Writes a flow version's text byte for byte, creating its folder; returns its path.
   * `checkout` is the root the flow was opened from: the host refuses the write when the
   * source's checkout is another one now. The host still makes the path.
   */
  writeFlow(
    source: SourceId,
    checkout: string,
    id: string,
    version: string,
    text: string,
    mode: WriteMode,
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
