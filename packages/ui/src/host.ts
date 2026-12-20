import type { SourceId } from "@flow-editor/core";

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

export interface Settings {
  /** Each source's checkout folder. */
  checkouts: Partial<Record<SourceId, string>>;
}

export interface ImportedFile {
  name: string;
  text: string;
}

/**
 * What the views need from the machine. The app gives a Tauri host (Rust commands); tests,
 * Playwright and `vite dev` give the in-memory one. Paths are the host's own: the views never
 * build them, they ask {@link Host.flowPath}.
 */
export interface Host {
  readonly kind: "memory" | "tauri";
  /** The flows of a source in a checkout. */
  listFlows(source: SourceId, checkout: string): Promise<FlowEntry[]>;
  /** Where a flow version lives in a checkout (the file may not exist yet). */
  flowPath(source: SourceId, checkout: string, id: string, version: string): Promise<string>;
  /** The file's text exactly as stored (BOM and line endings included). */
  readFile(path: string): Promise<string>;
  /** Writes a file; an existing CRLF file stays CRLF. Creates missing folders. */
  writeFile(path: string, text: string): Promise<void>;
  /** Asks for a folder; null when the owner cancels. */
  pickFolder(): Promise<string | null>;
  /** Asks for a definition file to import; null when cancelled. */
  importFile(): Promise<ImportedFile | null>;
  /** Asks where to export a definition and writes it; the path, or null when cancelled. */
  exportFile(suggestedName: string, text: string): Promise<string | null>;
  loadSettings(): Promise<Settings>;
  saveSettings(settings: Settings): Promise<void>;
}

/** LF text written in a file's existing line endings: what a host does on write. */
export function keepLineEndings(existing: string | undefined, text: string): string {
  if (existing === undefined || !existing.includes("\r\n")) return text;
  return text.replace(/\r?\n/g, "\r\n");
}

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
