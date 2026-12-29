import type { ContractFile, SourceId } from "@flow-editor/core";
import type { RunnerHost } from "@flow-editor/runner";
import { compareLiteVersions, parseLiteVersion } from "@flow-editor/source-lite";
import type { GitHubHost } from "./github.ts";
import type { PublishHost } from "./publish/host.ts";
import type { ReleaseHost } from "./updates/model.ts";

/** One version of a flow, as a file in the source's checkout. */
export interface FlowVersionFile {
  version: string;
  path: string;
  /** The path from the checkout's root, with `/`. */
  file: string;
  /**
   * On the checkout's origin/main, so it never changes; null when nobody can say. The file here
   * may still have another text than the published one ({@link Host.readPublished}).
   */
  published: boolean | null;
}

/** The file a flow was opened from, or that a new one is to be made as: what a save may write. */
export interface OpenedFile {
  /** The checkout's root, as {@link FlowsPlace} names it. */
  checkout: string;
  id: string;
  version: string;
  /** The path from the root, as {@link FlowVersionFile} has it. */
  file: string;
}

/** A flow in a checkout, with every version kept, oldest first. */
export interface FlowEntry {
  id: string;
  /** The folder of `flows.json` it is in (`shared`, `local`, …); null in an old folder. */
  folder: string | null;
  /** None when the flow is only on origin/main. */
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
  /** Whether it is known what is published, by which commit, and if not, why. */
  published: { known: boolean; why: string | null; revision: string | null };
  flows: FlowEntry[];
  /** What is wrong with the checkout itself. */
  problems: string[];
}

/** Which side panels are open. */
export interface Panels {
  sidebar: boolean;
  inspector: boolean;
}

/** The colours of the window: light, dark, or as the system has it. */
export type Mode = "light" | "dark" | "system";

/** What a folder is chosen as: the one flows checkout, or a source's product checkout. */
export type CheckoutOf = SourceId | "flows";

export interface Settings {
  /** The flows checkout: the repository with every source's flows. */
  flows?: string;
  /** Each source's product checkout: its schema, catalog and runner, and its old flows folder. */
  checkouts: Partial<Record<SourceId, string>>;
  /** Both are open until one is closed. */
  panels?: Panels;
  /** As the system until the owner chooses. */
  mode?: Mode;
}

/** The sources that have a product checkout, or will. */
const CHECKOUT_SOURCES: readonly SourceId[] = ["desktop", "lite", "brain"];

/**
 * The settings as the views use them, whatever the file holds: a person may have edited it. Each
 * value that is not what it should be is left out on its own, and the others are kept.
 */
export function settingsOf(raw: unknown): Settings {
  const obj = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const path = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
  const s = obj(raw);
  const kept = obj(s.checkouts);
  const panels = obj(s.panels);
  const flows = path(s.flows);
  const mode = (["light", "dark", "system"] as const).find((m) => m === s.mode);
  const checkouts: Settings["checkouts"] = {};
  for (const id of CHECKOUT_SOURCES) {
    const root = path(kept[id]);
    if (root !== undefined) checkouts[id] = root;
  }
  return {
    ...(flows !== undefined ? { flows } : {}),
    checkouts,
    panels: { sidebar: panels.sidebar !== false, inspector: panels.inspector !== false },
    ...(mode ? { mode } : {}),
  };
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
  | "folder-changed"
  | "outside"
  | "busy"
  | "held"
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
 * A flow's folder as it was read: what a new version's place among the others was counted from.
 * A version that came in since makes that count wrong.
 */
export interface FolderSeen {
  /** The commit that said what is published; null when nobody could. */
  revision: string | null;
  /** Each version file, with its text; null where the text was not read, or is not the one used. */
  files: { file: string; text: string | null }[];
}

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
  /** Updates the editor itself; none where it cannot. */
  readonly release?: ReleaseHost;
  /** Publishes flows to the flows repository. */
  readonly publisher: PublishHost;
  /** The sign-in and the app's own copy of the flows on GitHub, where the host keeps one. */
  readonly github?: GitHubHost;
  /** The settings; the checkouts kept in them are the ones in use. */
  loadSettings(): Promise<Settings>;
  /** The folder as that checkout would be kept, if it is one; changes nothing. */
  checkCheckout(what: CheckoutOf, folder: string): Promise<string>;
  /** Makes the folder the flows checkout, or a source's product checkout; the settings as kept. */
  setCheckout(what: CheckoutOf, folder: string): Promise<Settings>;
  /** Keeps which side panels are open in the settings. */
  savePanels(panels: Panels): Promise<void>;
  /** Keeps the colours chosen in the settings, and gives them to the window and its dialogs. */
  saveMode(mode: Mode): Promise<void>;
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
  /**
   * A flow version's text exactly as stored (BOM and line endings included). With `file`, the one
   * a listing named, it is refused when the version is in another file now.
   */
  readFlow(source: SourceId, id: string, version: string, file?: string): Promise<string>;
  /** The published text of a version at `revision`, the commit the listing named. */
  readPublished(source: SourceId, id: string, version: string, revision: string): Promise<string>;
  /**
   * Writes a flow version's text byte for byte, creating its folder; says where. `opened` is the
   * file the flow was opened from, or was to be made as: the host refuses the write when that is
   * in another checkout or folder now. The host still makes the path. With `seen`, it refuses too
   * (`folder-changed`) unless the flow's folder is as it was read when the file takes its place.
   * A file is replaced only with `base`, the text it had when it was read just before: when it has
   * another one as it would take its place, that is `folder-changed` too.
   */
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
  ): Promise<FlowVersionFile>;
  /** Asks for a folder; null when the owner cancels. */
  pickFolder(): Promise<string | null>;
  /** Asks for a definition file to import; null when cancelled. */
  importFile(): Promise<ImportedFile | null>;
  /** Asks where to export a definition and writes it; the path, or null when cancelled. */
  exportFile(suggestedName: string, text: string): Promise<string | null>;
}

/** A failure's message, for a note. */
export const failure = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Orders semver strings, pre-releases before their release; anything else sorts after, by text. */
export function compareSemver(a: string, b: string): number {
  const pa = parseLiteVersion(a);
  const pb = parseLiteVersion(b);
  if (!pa || !pb) return pa ? -1 : pb ? 1 : a.localeCompare(b);
  return compareLiteVersions(pa, pb);
}
