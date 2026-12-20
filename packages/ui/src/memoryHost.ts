import type { SourceId } from "@flow-editor/core";
import {
  compareSemver,
  type FlowEntry,
  type Host,
  type ImportedFile,
  keepLineEndings,
  type Settings,
} from "./host.ts";

/** Where each source keeps its definitions inside its checkout. */
const FLOWS_DIR: Partial<Record<SourceId, string>> = {
  desktop: "crates/tamma-workflows/flows",
};

const skipped = (name: string) => name.endsWith(".schema.json") || name.startsWith("flow-catalog");

export interface MemoryHostSeed {
  settings?: Settings;
  /** Path (with `/`) to file text. */
  files?: Record<string, string>;
}

/**
 * A host that keeps files in memory, for tests, Playwright and `vite dev`. Paths use `/`.
 * Pickers answer from {@link MemoryHost.next}, which a test sets before it clicks.
 */
export class MemoryHost implements Host {
  readonly kind = "memory" as const;
  readonly files = new Map<string, string>();
  private settings: Settings;
  readonly next: { folder?: string | null; importFile?: ImportedFile | null } = {};

  constructor(seed: MemoryHostSeed = {}) {
    this.settings = structuredClone(seed.settings ?? { checkouts: {} });
    for (const [p, t] of Object.entries(seed.files ?? {})) this.files.set(p, t);
  }

  private flowsDir(source: SourceId, checkout: string): string | null {
    const dir = FLOWS_DIR[source];
    return dir ? `${checkout.replace(/\/+$/, "")}/${dir}` : null;
  }

  async listFlows(source: SourceId, checkout: string): Promise<FlowEntry[]> {
    const dir = this.flowsDir(source, checkout);
    if (!dir) return [];
    const byId = new Map<string, FlowEntry>();
    for (const path of this.files.keys()) {
      if (!path.startsWith(`${dir}/`)) continue;
      const parts = path.slice(dir.length + 1).split("/");
      if (parts.length !== 2) continue;
      const [id, name] = parts as [string, string];
      if (!name.endsWith(".json") || skipped(name)) continue;
      const entry = byId.get(id) ?? { id, versions: [] };
      entry.versions.push({ version: name.slice(0, -".json".length), path });
      byId.set(id, entry);
    }
    const flows = [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
    for (const f of flows) f.versions.sort((a, b) => compareSemver(a.version, b.version));
    return flows;
  }

  async flowPath(source: SourceId, checkout: string, id: string, version: string) {
    const dir = this.flowsDir(source, checkout);
    if (!dir) throw new Error(`the ${source} source has no flows folder yet`);
    return `${dir}/${id}/${version}.json`;
  }

  async readFile(path: string): Promise<string> {
    const text = this.files.get(path);
    if (text === undefined) throw new Error(`${path} is missing`);
    return text;
  }

  async writeFile(path: string, text: string): Promise<void> {
    this.files.set(path, keepLineEndings(this.files.get(path), text));
  }

  async pickFolder(): Promise<string | null> {
    const folder = this.next.folder ?? null;
    delete this.next.folder;
    return folder;
  }

  async importFile(): Promise<ImportedFile | null> {
    const file = this.next.importFile ?? null;
    delete this.next.importFile;
    return file;
  }

  async exportFile(suggestedName: string, text: string): Promise<string | null> {
    const path = `/exports/${suggestedName}`;
    this.files.set(path, text);
    return path;
  }

  async loadSettings(): Promise<Settings> {
    return structuredClone(this.settings);
  }

  async saveSettings(settings: Settings): Promise<void> {
    this.settings = structuredClone(settings);
  }
}
