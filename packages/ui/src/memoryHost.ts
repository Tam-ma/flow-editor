import type { ContractFile, SourceId } from "@flow-editor/core";
import {
  type CheckoutOf,
  compareSemver,
  type FlowEntry,
  type FlowVersionFile,
  type Host,
  HostError,
  type ImportedFile,
  type Listing,
  type Panels,
  type Settings,
  type WriteMode,
} from "./host.ts";
import { MemoryRunner } from "./run/memoryRunner.ts";
import { SOURCES } from "./sources.ts";

/** Each source's old folder in its product checkout, as the Tauri host's `legacy` has them. */
const OLD_FOLDER: Partial<Record<SourceId, string>> = {
  desktop: "crates/tamma-workflows/flows",
  lite: "crates/tamma-brain-core/packs",
};

/** The folders of the flows checkout a source's flows are in; the first takes a new flow. */
const FOLDERS: Record<SourceId, readonly string[]> = {
  desktop: ["local", "shared"],
  lite: ["lite"],
  brain: ["brain"],
};

/** Where a contract file is in a product checkout, by the name the page knows it by. */
const contractPath = (source: SourceId, name: string) =>
  source === "desktop" ? `${OLD_FOLDER.desktop}/${name}` : name;

/** Lite's release manifests: read whatever their names, next to the files with fixed ones. */
const LITE_RELEASES = "deploy/lite/releases/";

/** The folder under a checkout that makes it one, per source. */
const MARKER: Partial<Record<SourceId, string>> = {
  desktop: "crates/tamma-workflows",
  lite: "crates/tamma-brain-core",
};

/** Files of Desktop's old folder that are not definitions. */
const skipped = (name: string) => name.endsWith(".schema.json") || name.startsWith("flow-catalog");

/** Where a source's flows are: folders of the flows checkout, or one old folder. */
interface Place {
  root: string;
  kind: "flows" | "old";
  source: SourceId;
  folders: { name: string | null; path: string }[];
  /** The flows checkout's other folders. */
  others: { name: string | null; path: string }[];
}

/** A folder without its trailing slashes, in one pass (no regex to backtrack). */
function trimSlashes(folder: string): string {
  let end = folder.length;
  while (end > 1 && folder.charCodeAt(end - 1) === 47 /* "/" */) end--;
  return folder.slice(0, end);
}

const plainSegment = (s: string) => s !== "" && s !== "." && s !== ".." && /^[a-z0-9._-]+$/.test(s);
const isFlowId = (s: string) => /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(s);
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
  /** The paths on origin/main; none by default. Null: that is unknown. */
  published?: readonly string[] | null;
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
  /** The files on origin/main, by path; null when nobody can say what is published. */
  published: Set<string> | null;
  /** Files that are there but cannot be read: path to the reason. */
  readonly unreadable = new Map<string, string>();
  private settings: Settings;
  /** Each source's product checkout, as the host confines reads to it. */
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
    this.published = seed.published === null ? null : new Set(seed.published ?? []);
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

  /** The folders `flows.json` names in the flows checkout at `folder`; throws when it is none. */
  private layout(folder: string): { root: string; folders: Map<string, string> } {
    const root = trimSlashes(folder);
    const text = this.files.get(`${root}/flows.json`);
    if (text === undefined) {
      throw new HostError(
        "not-a-checkout",
        `${root} is not a flows checkout: it has no flows.json`,
      );
    }
    const json = JSON.parse(text) as {
      layout_version?: unknown;
      sources?: Record<string, { path: string }>;
    };
    if (json.layout_version !== 1) {
      throw new HostError(
        "not-a-checkout",
        `${root} has a flows.json this editor cannot read: its layout_version is ${json.layout_version}, and the editor knows 1. If it is newer, update the editor`,
      );
    }
    return {
      root,
      folders: new Map(Object.entries(json.sources ?? {}).map(([k, v]) => [k, v.path])),
    };
  }

  /** The flows checkout, unless it has no flows for the source yet and the old folder does. */
  private place(source: SourceId): Place {
    const product = this.roots.get(source);
    const path = OLD_FOLDER[source];
    const old: Place | null =
      product && path
        ? { root: product, kind: "old", source, folders: [{ name: null, path }], others: [] }
        : null;
    if (!this.settings.flows) {
      if (old) return old;
      throw new HostError("not-a-checkout", "choose the flows checkout first");
    }
    const { root, folders } = this.layout(this.settings.flows);
    const all = [...folders].map(([name, path]) => ({ name, path }));
    const mine = FOLDERS[source];
    const place: Place = {
      root,
      kind: "flows",
      source,
      folders: mine.flatMap((n) => all.filter((f) => f.name === n)),
      others: all.filter((f) => !mine.includes(f.name)),
    };
    return old && this.scan(place).length === 0 && this.scan(old).length > 0 ? old : place;
  }

  /** Every version file of the place's folders. */
  private scan(place: Place): { id: string; folder: number; version: string; file: string }[] {
    const out: { id: string; folder: number; version: string; file: string }[] = [];
    place.folders.forEach(({ path }, folder) => {
      const dir = `${place.root}/${path}/`;
      for (const file of this.files.keys()) {
        if (!file.startsWith(dir)) continue;
        const parts = file.slice(dir.length).split("/");
        if (parts.length !== 2) continue;
        const [id, name] = parts as [string, string];
        const version = this.versionOf(place, file, name);
        if (version === null || (place.kind === "flows" && !isFlowId(id))) continue;
        out.push({ id, folder, version, file: file.slice(place.root.length + 1) });
      }
    });
    return out.sort(
      (a, b) =>
        a.id.localeCompare(b.id) || a.folder - b.folder || compareSemver(a.version, b.version),
    );
  }

  private versionOf(place: Place, path: string, name: string): string | null {
    if (!name.endsWith(".json")) return null;
    const stem = name.slice(0, -".json".length);
    if (place.kind === "flows") return isSemver(stem) ? stem : null;
    if (place.source !== "lite") return skipped(name) ? null : stem;
    if (stem !== "pack") return stem.startsWith("pack-") ? stem.slice("pack-".length) : null;
    try {
      return (JSON.parse(this.files.get(path) ?? "") as { version?: string }).version ?? null;
    } catch {
      return null;
    }
  }

  /** The version file, from the place's root. */
  private file(place: Place, id: string, version: string, asked?: string): string {
    if (!(place.kind === "flows" ? isFlowId(id) : plainSegment(id))) {
      throw new HostError("invalid", `"${id}" is not a flow id`);
    }
    if (!isSemver(version)) {
      throw new HostError("invalid", `"${version}" is not a version (major.minor.patch)`);
    }
    const has = (f: { path: string }) =>
      [...this.files.keys()].some((p) => p.startsWith(`${place.root}/${f.path}/${id}/`));
    const wanted = asked === undefined ? undefined : place.folders.find((f) => f.name === asked);
    if (asked !== undefined && !wanted) {
      throw new HostError("invalid", `${place.source} flows are not in ${asked}`);
    }
    const there = place.folders.find(has);
    if (there && wanted && there !== wanted) {
      throw new HostError(
        "invalid",
        `${id} is already a flow in ${there.path}: its versions stay there`,
      );
    }
    const folder = there ?? wanted ?? place.folders[0];
    if (!folder) {
      throw new HostError("missing", `flows.json names no folder for ${place.source} flows`);
    }
    const clash = place.others.find(
      (o) => (folder.name === "shared" || o.name === "shared") && has(o),
    );
    if (!there && clash) {
      throw new HostError(
        "invalid",
        `${id} is already a flow in ${clash.path}, and a shared flow's id is used nowhere else`,
      );
    }
    const dir = `${folder.path}/${id}`;
    if (place.kind === "old" && place.source === "lite") {
      const first = `${dir}/pack.json`;
      return this.versionOf(place, `${place.root}/${first}`, "pack.json") === version
        ? first
        : `${dir}/pack-${version}.json`;
    }
    return `${dir}/${version}.json`;
  }

  private versionFile(place: Place, version: string, file: string): FlowVersionFile {
    const path = `${place.root}/${file}`;
    return { version, path, file, published: this.published ? this.published.has(path) : null };
  }

  loadSettings(): Promise<Settings> {
    return this.run("loadSettings", () => {
      this.adoptCheckouts();
      const checkouts = { ...this.settings.checkouts, ...Object.fromEntries(this.roots) };
      return structuredClone({ ...this.settings, checkouts });
    });
  }

  checkCheckout(what: CheckoutOf, folder: string): Promise<string> {
    return this.run("checkCheckout", () =>
      what === "flows" ? this.layout(folder).root : this.checked(what, folder),
    );
  }

  setCheckout(what: CheckoutOf, folder: string): Promise<Settings> {
    return this.run("setCheckout", () => {
      if (what === "flows") {
        this.settings = { ...this.settings, flows: this.layout(folder).root };
        return structuredClone(this.settings);
      }
      const root = this.checked(what, folder);
      this.settings = {
        ...this.settings,
        checkouts: { ...this.settings.checkouts, [what]: root },
      };
      this.roots.set(what, root);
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
      const root = this.root(source);
      const names = [...(SOURCES.find((s) => s.id === source)?.contractFiles ?? [])];
      if (source === "lite") {
        const dir = `${root}/${LITE_RELEASES}`;
        const releases = [...this.files.keys()].filter((p) => p.startsWith(dir)).sort();
        names.push(...releases.map((p) => p.slice(root.length + 1)));
      }
      return names.map((name): ContractFile => {
        const path = `${root}/${contractPath(source, name)}`;
        const message = this.unreadable.get(path);
        if (message !== undefined) return { state: "unreadable", name, message };
        const text = this.files.get(path);
        return text === undefined ? { state: "missing", name } : { state: "present", name, text };
      });
    });
  }

  listFlows(source: SourceId): Promise<Listing> {
    return this.run("listFlows", () => {
      const place = this.place(source);
      const problems: string[] = [];
      const flows: FlowEntry[] = [];
      for (const f of this.scan(place)) {
        const folder = place.folders[f.folder]!;
        let entry = flows.at(-1);
        if (entry?.id !== f.id) {
          entry = { id: f.id, folder: folder.name, versions: [], ahead: [] };
          flows.push(entry);
        } else if (entry.folder !== folder.name) {
          const problem = `${f.id} is in more than one folder; a shared flow's id is used nowhere else. The one in ${folder.path} is left out here`;
          if (!problems.includes(problem)) problems.push(problem);
          continue;
        }
        entry.versions.push(this.versionFile(place, f.version, f.file));
      }
      for (const e of flows) {
        const dir = e.versions[0]!.path.slice(0, -e.versions[0]!.path.split("/").at(-1)!.length);
        for (const p of this.published ?? []) {
          if (!p.startsWith(dir) || e.versions.some((v) => v.path === p)) continue;
          const version = p.slice(dir.length).replace(/^pack-|\.json$/g, "");
          if (isSemver(version)) e.ahead.push(version);
        }
        e.ahead.sort(compareSemver);
      }
      return {
        place: {
          checkout: place.root,
          kind: place.kind,
          folders: place.folders.map((f) => f.path),
          names: place.folders.flatMap((f) => (f.name === null ? [] : [f.name])),
        },
        published: {
          known: this.published !== null,
          why: this.published === null ? "git cannot read origin/main of this checkout" : null,
        },
        flows,
        problems,
      };
    });
  }

  flowPath(
    source: SourceId,
    id: string,
    version: string,
    folder?: string,
  ): Promise<FlowVersionFile> {
    return this.run("flowPath", () => {
      const place = this.place(source);
      return this.versionFile(place, version, this.file(place, id, version, folder));
    });
  }

  readFlow(source: SourceId, id: string, version: string): Promise<string> {
    return this.run("readFlow", () => {
      const place = this.place(source);
      const path = `${place.root}/${this.file(place, id, version)}`;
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
    folder?: string,
  ): Promise<string> {
    return this.run("writeFlow", () => {
      const place = this.place(source);
      if (place.root !== checkout) {
        throw new HostError(
          "checkout-changed",
          `the flows are now in ${place.root}, and this was opened from ${checkout}`,
        );
      }
      const path = `${place.root}/${this.file(place, id, version, folder)}`;
      if (this.published?.has(path)) {
        throw new HostError(
          "published",
          `${id} ${version} is published: it never changes. Make a new version`,
        );
      }
      if (this.published === null && mode === "replace") {
        throw new HostError(
          "published-unknown",
          `whether ${id} ${version} is published is unknown: git cannot read origin/main of this checkout`,
        );
      }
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
