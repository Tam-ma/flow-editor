import type { ContractFile, SourceId } from "@flow-editor/core";
import { parseLiteVersion } from "@flow-editor/source-lite";
import { type GitHubHost, type GitHubSeed, MemoryGitHub } from "./github.ts";
import {
  type CheckoutOf,
  compareSemver,
  type FlowEntry,
  type FlowVersionFile,
  type FolderSeen,
  type Host,
  HostError,
  type ImportedFile,
  type Listing,
  type Mode,
  type OpenedFile,
  type Panels,
  type Settings,
  settingsOf,
  type WriteMode,
} from "./host.ts";
import { MemoryPublisher } from "./publish/memoryPublisher.ts";
import { MemoryRunner } from "./run/memoryRunner.ts";
import { SOURCES, sourceOf } from "./sources.ts";
import { MemoryRelease, type MemoryReleaseSeed } from "./updates/memoryRelease.ts";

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
const MARKER: Record<SourceId, string> = {
  desktop: "crates/tamma-workflows",
  lite: "crates/tamma-brain-core",
  brain: "apps/tamma-elsa",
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
/** Desktop's own pattern also takes `--`, and a `-` at the end of a word. */
const isFlowId = (source: SourceId, s: string) =>
  /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(s) ||
  (source === "desktop" && /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(s));
const isSemver = (s: string) => /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(s);

/** What the in-memory host does, by name: what a test can hold, fail or count. */
export type MemoryOp =
  | "loadSettings"
  | "checkCheckout"
  | "setCheckout"
  | "savePanels"
  | "saveMode"
  | "readContract"
  | "listFlows"
  | "flowPath"
  | "readFlow"
  | "readPublished"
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
  /** Their text there, by path: the file's own when not given. */
  publishedTexts?: Record<string, string>;
  /** The app's own copy from GitHub, in a made-up state or with a custom host. */
  github?: GitHubSeed | GitHubHost;
  /** Folder of the app's own copy, used when no developer flows folder is chosen. */
  copyRoot?: string;
  /** Folders of fetched rules per source, used when no developer product folder is chosen. */
  copyContracts?: Partial<Record<SourceId, string>>;
  /** The made-up updater: this version, the system, and what a check finds. */
  release?: MemoryReleaseSeed;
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
  readonly release: MemoryRelease;
  readonly publisher = new MemoryPublisher();
  readonly github?: GitHubHost;
  readonly files = new Map<string, string>();
  /** The files on origin/main, by path; null when nobody can say what is published. */
  published: Set<string> | null;
  /** The text of each, when it is another than the file has when the test starts. */
  readonly publishedTexts = new Map<string, string>();
  /** The commit origin/main is at. */
  revision = "0123456789".repeat(4);
  /** Files that are there but cannot be read: path to the reason. */
  readonly unreadable = new Map<string, string>();
  private settings: Settings;
  /** Each source's product checkout, as the host confines reads to it. */
  private readonly roots = new Map<SourceId, string>();
  /** The folders kept in the settings that cannot be opened now, and why. */
  private readonly lost = new Map<SourceId, string>();
  /** The app's own copy folder, when GitHub copy mode is active. */
  private readonly copyRoot?: string;
  /** Fetched contract roots per source, used when no developer folder is chosen. */
  private readonly copyContracts: Partial<Record<SourceId, string>>;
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
    this.release = new MemoryRelease(seed.release);
    if (seed.github) {
      this.github = typeof seed.github === "string" ? new MemoryGitHub(seed.github) : seed.github;
    }
    this.copyRoot = seed.copyRoot;
    this.copyContracts = seed.copyContracts ?? {};
    this.settings = settingsOf(structuredClone(seed.settings));
    for (const [p, t] of Object.entries(seed.files ?? {})) this.files.set(p, t);
    this.published = seed.published === null ? null : new Set(seed.published ?? []);
    for (const p of seed.published ?? []) {
      const text = seed.publishedTexts?.[p] ?? this.files.get(p);
      if (text !== undefined) this.publishedTexts.set(p, text);
    }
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
   * Runs an operation: counted, failed when asked, its answer or refusal worked out when called
   * and given once any hold on the call is released (as a slow disk would).
   */
  private async run<T>(op: MemoryOp, work: () => T): Promise<T> {
    this.calls.push(op);
    const gate = this.holds.get(op)?.shift();
    const failure = this.failNext[op];
    delete this.failNext[op];
    this.active[op] = (this.active[op] ?? 0) + 1;
    this.maxConcurrent[op] = Math.max(this.maxConcurrent[op] ?? 0, this.active[op] ?? 0);
    try {
      let answer: { value: T } | { error: unknown };
      try {
        if (failure) throw failure;
        answer = { value: work() };
      } catch (error) {
        answer = { error };
      }
      if (gate) await gate;
      if ("error" in answer) throw answer.error;
      return answer.value;
    } finally {
      this.active[op] = (this.active[op] ?? 1) - 1;
    }
  }

  private adoptCheckouts(): void {
    this.roots.clear();
    this.lost.clear();
    for (const [source, folder] of Object.entries(this.settings.checkouts)) {
      const id = source as SourceId;
      try {
        if (folder) this.roots.set(id, this.checked(id, folder));
      } catch (e) {
        // Not adopted, and not taken for one never chosen either.
        const why = e instanceof Error ? e.message : String(e);
        const name = sourceOf(id).displayName;
        this.lost.set(id, `The ${name} folder ${folder} cannot be opened: ${why}`);
      }
    }
  }

  /** The folder as a checkout root; throws unless it holds the source's marker folder. */
  private checked(source: SourceId, folder: string): string {
    const marker = MARKER[source];
    const root = trimSlashes(folder);
    const prefix = `${root}/${marker}/`;
    if (![...this.files.keys()].some((p) => p.startsWith(prefix))) {
      throw new HostError(
        "not-a-checkout",
        `${root} is not the right folder: it has no ${marker} folder`,
      );
    }
    return root;
  }

  private hasDeveloperFolders(): boolean {
    return Boolean(this.settings.flows || Object.values(this.settings.checkouts).some(Boolean));
  }

  private root(source: SourceId): string {
    const root = this.roots.get(source);
    const lost = this.lost.get(source);
    if (lost !== undefined) throw new HostError("missing", lost);
    if (!root) {
      const fetched = !this.hasDeveloperFolders() ? this.copyContracts[source] : undefined;
      if (fetched) return trimSlashes(fetched);
      throw new HostError(
        "not-a-checkout",
        `choose the ${sourceOf(source).displayName} folder first`,
      );
    }
    return root;
  }

  /** The folders `flows.json` names in the flows checkout at `folder`; throws when it is none. */
  private layout(folder: string): { root: string; folders: Map<string, string> } {
    const root = trimSlashes(folder);
    const text = this.files.get(`${root}/flows.json`);
    if (text === undefined) {
      throw new HostError("not-a-checkout", `${root} is not a flows folder: it has no flows.json`);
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
    const flowsRoot =
      this.settings.flows ?? (!this.hasDeveloperFolders() ? this.copyRoot : undefined);
    if (!flowsRoot) {
      if (old) return old;
      throw new HostError("not-a-checkout", "choose the flows folder first");
    }
    const { root, folders } = this.layout(flowsRoot);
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
        if (version === null || (place.kind === "flows" && !isFlowId(place.source, id))) continue;
        if (!this.isVersion(place, version)) continue;
        out.push({ id, folder, version, file: file.slice(place.root.length + 1) });
      }
    });
    return out.sort(
      (a, b) =>
        a.id.localeCompare(b.id) || a.folder - b.folder || compareSemver(a.version, b.version),
    );
  }

  /** Lite's old packs may have a pre-release. */
  private isVersion(place: Place, version: string): boolean {
    return place.kind === "old" && place.source === "lite"
      ? parseLiteVersion(version) !== null
      : isSemver(version);
  }

  private versionOf(place: Place, path: string, name: string): string | null {
    if (!name.endsWith(".json")) return null;
    const stem = name.slice(0, -".json".length);
    if (place.kind === "flows") return isSemver(stem) ? stem : null;
    if (place.source !== "lite") return skipped(name) ? null : stem;
    if (stem !== "pack") return stem.startsWith("pack-") ? stem.slice("pack-".length) : null;
    const text = this.files.get(path) ?? this.publishedTexts.get(path) ?? "";
    try {
      return (JSON.parse(text) as { version?: string }).version ?? null;
    } catch {
      return null;
    }
  }

  /** The flow version a path is, in the place's folders. */
  private inPlace(
    place: Place,
    path: string,
  ): { id: string; folder: string | null; version: string } | null {
    for (const f of place.folders) {
      const dir = `${place.root}/${f.path}/`;
      const [id, name, ...more] = path.startsWith(dir) ? path.slice(dir.length).split("/") : [];
      if (!id || !name || more.length) continue;
      const version = this.versionOf(place, path, name);
      if (version !== null && this.isVersion(place, version)) {
        return { id, folder: f.name, version };
      }
    }
    return null;
  }

  /**
   * Refuses when the flow's folder, or what is published, is not as it was read. The file that is
   * `replaced` must have been read: nothing is written over but the text that was seen.
   */
  private asSeen(
    place: Place,
    id: string,
    dir: string,
    seen: FolderSeen,
    replaced: string | null,
  ): void {
    const now = [...this.files].filter(([p]) => p.startsWith(dir) && this.inPlace(place, p));
    const was = new Map(seen.files.map((f) => [`${place.root}/${f.file}`, f.text]));
    const same =
      now.length === was.size &&
      now.every(([path, text]) => {
        const read = was.get(path) ?? null;
        return was.has(path) && (read === null ? path !== replaced : read === text);
      });
    const revision = this.published === null ? null : this.revision;
    if (!same || revision !== seen.revision) {
      throw new HostError("folder-changed", `the files of ${id} changed while it was saved`);
    }
  }

  /** Refuses when `opened` is in another checkout now, or another file of it. */
  private stillHas(place: Place, opened: OpenedFile, folder?: string): void {
    if (place.root !== opened.checkout) {
      throw new HostError(
        "checkout-changed",
        `the flows are now in ${place.root}, and this was opened from ${opened.checkout}`,
      );
    }
    const now = this.file(place, opened.id, opened.version, folder);
    if (now !== opened.file) {
      throw new HostError(
        "checkout-changed",
        `${opened.id} ${opened.version} is now ${now}, and this was opened as ${opened.file}`,
      );
    }
  }

  /** The version file, from the place's root. */
  private file(place: Place, id: string, version: string, asked?: string): string {
    if (!(place.kind === "flows" ? isFlowId(place.source, id) : plainSegment(id))) {
      throw new HostError("invalid", `"${id}" is not a flow id`);
    }
    if (!this.isVersion(place, version)) {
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
      this.lost.delete(what);
      return structuredClone(this.settings);
    });
  }

  savePanels(panels: Panels): Promise<void> {
    return this.run("savePanels", () => {
      this.settings = { ...this.settings, panels: { ...panels } };
    });
  }

  saveMode(mode: Mode): Promise<void> {
    return this.run("saveMode", () => {
      this.settings = { ...this.settings, mode };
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
      for (const path of this.published ?? []) {
        const at = this.inPlace(place, path);
        if (!at) continue;
        let entry = flows.find((e) => e.id === at.id);
        if (!entry) {
          entry = { id: at.id, folder: at.folder, versions: [], ahead: [] };
          flows.push(entry);
        }
        if (!entry.versions.some((v) => v.version === at.version)) entry.ahead.push(at.version);
      }
      for (const e of flows) e.ahead.sort(compareSemver);
      flows.sort((a, b) => a.id.localeCompare(b.id));
      return {
        place: {
          checkout: place.root,
          kind: place.kind,
          folders: place.folders.map((f) => f.path),
          names: place.folders.flatMap((f) => (f.name === null ? [] : [f.name])),
        },
        published: {
          known: this.published !== null,
          why: this.published === null ? "git cannot read what is published" : null,
          revision: this.published === null ? null : this.revision,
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

  readFlow(source: SourceId, id: string, version: string, file?: string): Promise<string> {
    return this.run("readFlow", () => {
      const place = this.place(source);
      if (file !== undefined) this.stillHas(place, { checkout: place.root, id, version, file });
      const path = `${place.root}/${this.file(place, id, version)}`;
      const text = this.files.get(path);
      if (text === undefined) throw new HostError("missing", `${path} is missing`);
      return text;
    });
  }

  readPublished(source: SourceId, id: string, version: string, revision: string): Promise<string> {
    return this.run("readPublished", () => {
      if (revision !== this.revision) throw new HostError("invalid", `no commit ${revision}`);
      const place = this.place(source);
      for (const path of this.published ?? []) {
        const at = this.inPlace(place, path);
        if (at?.id !== id || at.version !== version) continue;
        const text = this.publishedTexts.get(path) ?? this.files.get(path);
        if (text !== undefined) return text;
      }
      throw new HostError("missing", `${id} ${version} is not published`);
    });
  }

  writeFlow(
    source: SourceId,
    opened: OpenedFile,
    id: string,
    version: string,
    text: string,
    mode: WriteMode,
    folder?: string,
    seen?: FolderSeen,
    base?: string,
  ): Promise<FlowVersionFile> {
    return this.run("writeFlow", () => {
      const place = this.place(source);
      this.stillHas(place, opened, folder);
      const file = this.versionFile(place, version, this.file(place, id, version, folder));
      const { path } = file;
      if (file.published) {
        throw new HostError(
          "published",
          `${id} ${version} is published: it never changes. Make a new version`,
        );
      }
      if (this.published === null && mode === "replace") {
        throw new HostError(
          "published-unknown",
          `whether ${id} ${version} is published is unknown: git cannot read what is published`,
        );
      }
      if (mode === "create" && this.files.has(path)) {
        throw new HostError("exists", `${path} already exists`);
      }
      const dir = path.slice(0, path.lastIndexOf("/") + 1);
      if (seen) this.asSeen(place, id, dir, seen, mode === "create" ? null : path);
      // What is replaced has the very text that was read just before.
      if (mode !== "create" && base === undefined) {
        throw new HostError("invalid", `${id} ${version} is replaced only with the text it has`);
      }
      if (mode !== "create" && this.files.get(path) !== base) {
        throw new HostError("folder-changed", `${id} ${version} changed while it was saved`);
      }
      this.files.set(path, text);
      return file;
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
