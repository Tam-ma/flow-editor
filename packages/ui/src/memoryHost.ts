import type { ContractFile, SourceId } from "@flow-editor/core";
import {
  compareSemver,
  type FlowEntry,
  type Host,
  HostError,
  type ImportedFile,
  type Panels,
  type Settings,
  type WriteMode,
} from "./host.ts";
import { MemoryRunner } from "./run/memoryRunner.ts";
import { SOURCES } from "./sources.ts";

/** Where each source keeps its definitions inside its checkout. */
const FLOWS_DIR: Partial<Record<SourceId, string>> = {
  desktop: "crates/tamma-workflows/flows",
};

/** The contract files in each source's flows folder: the only names `readContract` reads. */
const contractFiles = (source: SourceId) =>
  SOURCES.find((s) => s.id === source)?.contractFiles ?? [];

/** The folder under a checkout that makes it one, per source. */
const MARKER: Partial<Record<SourceId, string>> = {
  desktop: "crates/tamma-workflows",
};

const skipped = (name: string) => name.endsWith(".schema.json") || name.startsWith("flow-catalog");

/** A folder without its trailing slashes, in one pass (no regex to backtrack). */
function trimSlashes(folder: string): string {
  let end = folder.length;
  while (end > 1 && folder.charCodeAt(end - 1) === 47 /* "/" */) end--;
  return folder.slice(0, end);
}

const plainSegment = (s: string) => s !== "" && s !== "." && s !== ".." && /^[a-z0-9._-]+$/.test(s);
const isSemver = (s: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(s);

/** What the in-memory host does, by name: what a test can hold, fail or count. */
export type MemoryOp =
  | "loadSettings"
  | "checkCheckout"
  | "setCheckout"
  | "savePanels"
  | "readContract"
  | "listFlows"
  | "flowPath"
  | "readFlow"
  | "writeFlow"
  | "pickFolder"
  | "importFile"
  | "exportFile";

export interface MemoryHostSeed {
  settings?: Settings;
  /** Path (with `/`) to file text. */
  files?: Record<string, string>;
  /** How long a step of a simulated run seems to take, in ms. */
  stepMs?: number;
}

/**
 * A host that keeps files in memory, for tests, Playwright and `vite dev`. Paths use `/`.
 * Pickers answer from {@link MemoryHost.next}, which a test sets before it clicks. A test can
 * also hold the next call of an operation until it releases it ({@link MemoryHost.hold}), make
 * the next call fail ({@link MemoryHost.failNext}), and see the calls made ({@link calls}).
 */
export class MemoryHost implements Host {
  readonly kind = "memory" as const;
  readonly runner: MemoryRunner;
  readonly files = new Map<string, string>();
  /** Files that are there but cannot be read: path to the reason. */
  readonly unreadable = new Map<string, string>();
  private settings: Settings;
  /** Each source's checkout, as the host confines reads and writes to it. */
  private readonly roots = new Map<SourceId, string>();
  readonly next: { folder?: string | null; importFile?: ImportedFile | null } = {};
  readonly failNext: Partial<Record<MemoryOp, Error>> = {};
  /** Every operation called, in order. */
  readonly calls: MemoryOp[] = [];
  /** The most calls of each operation that were under way at once. */
  readonly maxConcurrent: Partial<Record<MemoryOp, number>> = {};
  private readonly active: Partial<Record<MemoryOp, number>> = {};
  private readonly holds = new Map<MemoryOp, Promise<void>[]>();

  constructor(seed: MemoryHostSeed = {}) {
    this.runner = new MemoryRunner(seed.stepMs);
    this.settings = structuredClone(seed.settings ?? { checkouts: {} });
    for (const [p, t] of Object.entries(seed.files ?? {})) this.files.set(p, t);
    this.adoptCheckouts();
  }

  /** Holds the next call of `op` until the returned function is called. */
  hold(op: MemoryOp): () => void {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    this.holds.set(op, [...(this.holds.get(op) ?? []), gate]);
    return release;
  }

  /**
   * Runs an operation: counted, failed when asked, its answer computed when called and given
   * once any hold on the call is released (as a slow disk would).
   */
  private async run<T>(op: MemoryOp, work: () => T): Promise<T> {
    this.calls.push(op);
    const gate = this.holds.get(op)?.shift();
    const failure = this.failNext[op];
    delete this.failNext[op];
    this.active[op] = (this.active[op] ?? 0) + 1;
    this.maxConcurrent[op] = Math.max(this.maxConcurrent[op] ?? 0, this.active[op] ?? 0);
    try {
      if (failure) {
        if (gate) await gate;
        throw failure;
      }
      const answer = work();
      if (gate) await gate;
      return answer;
    } finally {
      this.active[op] = (this.active[op] ?? 1) - 1;
    }
  }

  private adoptCheckouts(): void {
    this.roots.clear();
    for (const [source, folder] of Object.entries(this.settings.checkouts)) {
      try {
        if (folder) this.roots.set(source as SourceId, this.checked(source as SourceId, folder));
      } catch {
        // A kept folder that is no longer a checkout is not adopted.
      }
    }
  }

  /** The folder as a checkout root; throws unless it holds the source's marker folder. */
  private checked(source: SourceId, folder: string): string {
    const marker = MARKER[source];
    const root = trimSlashes(folder);
    if (!marker) throw new HostError("not-a-checkout", `the ${source} source cannot be opened yet`);
    const prefix = `${root}/${marker}/`;
    if (![...this.files.keys()].some((p) => p.startsWith(prefix))) {
      throw new HostError(
        "not-a-checkout",
        `${root} is not a checkout: it has no ${marker} folder`,
      );
    }
    return root;
  }

  private root(source: SourceId): string {
    const root = this.roots.get(source);
    if (!root) throw new HostError("not-a-checkout", `choose a ${source} checkout first`);
    return root;
  }

  private path(source: SourceId, id: string, version: string): string {
    const dir = FLOWS_DIR[source];
    if (!dir) throw new HostError("not-a-checkout", `the ${source} source has no flows folder yet`);
    if (!plainSegment(id)) throw new HostError("invalid", `"${id}" is not a flow id`);
    if (!isSemver(version)) {
      throw new HostError("invalid", `"${version}" is not a version (major.minor.patch)`);
    }
    return `${this.root(source)}/${dir}/${id}/${version}.json`;
  }

  loadSettings(): Promise<Settings> {
    return this.run("loadSettings", () => {
      this.adoptCheckouts();
      const checkouts = { ...this.settings.checkouts, ...Object.fromEntries(this.roots) };
      return structuredClone({ ...this.settings, checkouts });
    });
  }

  checkCheckout(source: SourceId, folder: string): Promise<string> {
    return this.run("checkCheckout", () => this.checked(source, folder));
  }

  setCheckout(source: SourceId, folder: string): Promise<Settings> {
    return this.run("setCheckout", () => {
      const root = this.checked(source, folder);
      this.settings = {
        ...this.settings,
        checkouts: { ...this.settings.checkouts, [source]: root },
      };
      this.roots.set(source, root);
      return structuredClone(this.settings);
    });
  }

  savePanels(panels: Panels): Promise<void> {
    return this.run("savePanels", () => {
      this.settings = { ...this.settings, panels: { ...panels } };
    });
  }

  readContract(source: SourceId): Promise<ContractFile[]> {
    return this.run("readContract", () => {
      const dir = `${this.root(source)}/${FLOWS_DIR[source]}`;
      return contractFiles(source).map((name): ContractFile => {
        const message = this.unreadable.get(`${dir}/${name}`);
        if (message !== undefined) return { state: "unreadable", name, message };
        const text = this.files.get(`${dir}/${name}`);
        return text === undefined ? { state: "missing", name } : { state: "present", name, text };
      });
    });
  }

  listFlows(source: SourceId): Promise<FlowEntry[]> {
    return this.run("listFlows", () => {
      const sub = FLOWS_DIR[source];
      const dir = `${this.root(source)}/${sub}`;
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
    });
  }

  flowPath(source: SourceId, id: string, version: string): Promise<string> {
    return this.run("flowPath", () => this.path(source, id, version));
  }

  readFlow(source: SourceId, id: string, version: string): Promise<string> {
    return this.run("readFlow", () => {
      const path = this.path(source, id, version);
      const text = this.files.get(path);
      if (text === undefined) throw new HostError("missing", `${path} is missing`);
      return text;
    });
  }

  writeFlow(
    source: SourceId,
    checkout: string,
    id: string,
    version: string,
    text: string,
    mode: WriteMode,
  ): Promise<string> {
    return this.run("writeFlow", () => {
      const root = this.root(source);
      if (root !== checkout) {
        throw new HostError(
          "checkout-changed",
          `the checkout is now ${root}, and this was opened from ${checkout}`,
        );
      }
      const path = this.path(source, id, version);
      if (mode === "create" && this.files.has(path)) {
        throw new HostError("exists", `${path} already exists`);
      }
      this.files.set(path, text);
      return path;
    });
  }

  pickFolder(): Promise<string | null> {
    return this.run("pickFolder", () => {
      const folder = this.next.folder ?? null;
      delete this.next.folder;
      return folder;
    });
  }

  importFile(): Promise<ImportedFile | null> {
    return this.run("importFile", () => {
      const file = this.next.importFile ?? null;
      delete this.next.importFile;
      return file;
    });
  }

  exportFile(suggestedName: string, text: string): Promise<string | null> {
    return this.run("exportFile", () => {
      const path = `/exports/${suggestedName}`;
      this.files.set(path, text);
      return path;
    });
  }
}
