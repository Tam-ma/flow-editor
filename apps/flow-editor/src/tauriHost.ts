import type { ContractFile, SourceId } from "@flow-editor/core";
import type {
  Order,
  Picked,
  PickedRecording,
  RunnerGet,
  RunnerHost,
  RunnerStatus,
  RunOutput,
  RunRequest,
  Started,
  ToolsProgress,
} from "@flow-editor/runner";
import {
  type CheckoutOf,
  type DeployAnswer,
  type FlowVersionFile,
  type FolderSeen,
  type Host,
  HostError,
  type HostErrorKind,
  type ImportedFile,
  type Listing,
  type MergeOrder,
  type Mode,
  type OpenedFile,
  type Panels,
  type PublishHost,
  type PublishInfo,
  type PublishMerge,
  type PublishPlan,
  type PublishRequest,
  type PublishState,
  type Release,
  type ReleaseHost,
  type ReviewAgent,
  type ReviewAnswers,
  type Settings,
  settingsOf,
  type WriteMode,
} from "@flow-editor/ui";
import { Channel, invoke } from "@tauri-apps/api/core";

/** A Rust command; its `HostError` (`{ kind, message }`) becomes a {@link HostError}. */
async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    const err = e as { kind?: HostErrorKind; message?: string } | string;
    if (typeof err === "object" && err?.kind) throw new HostError(err.kind, err.message ?? "");
    throw new HostError("io", typeof err === "string" ? err : String(e));
  }
}

/** The sources' runners, which the host finds, starts and stops (src-tauri/src/runner.rs). */
const runner: RunnerHost = {
  runnerStatus: (source: SourceId) => call<RunnerStatus>("runner_status", { source }),
  pickProject: () => call<Picked | null>("pick_project"),
  pickRecording: () => call<PickedRecording | null>("pick_recording"),
  saveStandIns: (suggestedName: string, text: string) =>
    call<string | null>("save_stand_ins", { suggestedName, text }),
  openStandIns: () => call<{ path: string; text: string } | null>("open_stand_ins"),
  pickRunner: (source: SourceId) => call<boolean>("pick_runner", { source }),
  forgetRunner: (source: SourceId) => call<void>("forget_runner", { source }),
  // The release the flows name, which GitHub's tooling downloads and keeps (src-tauri/src/github).
  getRunner: async (source: SourceId, get: RunnerGet) => {
    await call<unknown>("github_get_runner", { source, shown: get });
  },
  readRunner: (source: SourceId) => call<number | null>("github_runner_progress", { source }),
  toolsEpoch: (source: SourceId) => call<number>("tools_epoch", { source }),
  getTools: (source: SourceId, since: number) => call<void>("tools_start", { source, since }),
  readTools: (source: SourceId) => call<ToolsProgress>("tools_read", { source }),
  stopTools: (source: SourceId) => call<void>("tools_stop", { source }),
  reserveRun: () => call<number>("run_reserve"),
  startRun: (run: number, request: RunRequest) => call<Started>("run_start", { run, request }),
  readRun: (run: number) => call<RunOutput[]>("run_read", { run }),
  sendOrder: (run: number, order: Order) => call<string>("run_order", { run, order }),
  stopRun: (run: number) => call<void>("run_stop", { run }),
};

/** The editor's own updates (src-tauri/src/release.rs). */
const release: ReleaseHost = {
  system: /Windows/i.test(navigator.userAgent) ? "windows" : "macos",
  version: () => call<string>("release_version"),
  installed: () => call<boolean>("release_installed"),
  check: () => call<Release | null>("release_check"),
  download: (progress) => {
    const channel = new Channel<number | null>();
    channel.onmessage = progress;
    return call<void>("release_download", { progress: channel });
  },
  reserve: () => call<string>("release_reserve"),
  restart: (token, nothingUnsaved) => call<void>("release_restart", { token, nothingUnsaved }),
  unreserve: (token) => call<void>("release_unreserve", { token }),
  firstRun: () => call<boolean>("release_first_run"),
  sawFirstRun: () => call<void>("release_saw_first_run"),
};

/** Publishing, which the host does step by step (src-tauri/src/publish). */
const publisher: PublishHost = {
  info: () => call<PublishInfo>("publish_info"),
  start: (checkout: string, request: PublishRequest) =>
    call<number>("publish_start", { checkout, request }),
  read: (job: number) => call<PublishState>("publish_read", { job }),
  confirm: (job: number, ask: number, answers: ReviewAnswers) =>
    call<void>("publish_confirm", { job, ask, answers }),
  agents: () => call<ReviewAgent[]>("publish_agents"),
  review: (job: number, ask: number, agent: string) =>
    call<void>("publish_review", { job, ask, agent }),
  merges: () => call<PublishMerge[]>("publish_merges"),
  tellMerge: (pull: number, how: MergeOrder) =>
    call<string | null>("publish_tell_merge", { pull, how }),
  cancel: (job: number) => call<void>("publish_cancel", { job }),
  unfinished: () => call<PublishPlan[]>("publish_unfinished"),
  finish: (commit: string, how: "open" | "remove") =>
    call<number>("publish_finish", { commit, how }),
  progress: (folder: string, id: string, version: string, file: string) =>
    call<unknown>("publish_progress", { folder, id, version, file }),
  deploy: (commit: string, have: string | null) =>
    call<DeployAnswer>("publish_deploy", { commit, have }),
  open: (what: "pull" | "run" | "pulls", number: number) =>
    call<void>("publish_open", { what, number }),
};

/** The host inside the app: every call is a Rust command (src-tauri/src/lib.rs). */
export class TauriHost implements Host {
  readonly kind = "tauri" as const;
  readonly runner = runner;
  readonly release = release;
  readonly publisher = publisher;

  /** Tells the host the window is drawn, which the installer check in CI waits for. */
  ready(): Promise<void> {
    return call("app_ready");
  }

  async loadSettings(): Promise<Settings> {
    return settingsOf(await call<unknown>("load_settings"));
  }

  checkCheckout(what: CheckoutOf, folder: string): Promise<string> {
    return call("check_checkout", { what, folder });
  }

  async setCheckout(what: CheckoutOf, folder: string): Promise<Settings> {
    return settingsOf(await call<unknown>("set_checkout", { what, folder }));
  }

  savePanels(panels: Panels): Promise<void> {
    return call("save_panels", { panels });
  }

  saveMode(mode: Mode): Promise<void> {
    return call("save_mode", { mode });
  }

  readContract(source: SourceId): Promise<ContractFile[]> {
    return call("read_contract", { source });
  }

  listFlows(source: SourceId): Promise<Listing> {
    return call("list_flows", { source });
  }

  flowPath(
    source: SourceId,
    id: string,
    version: string,
    folder?: string,
  ): Promise<FlowVersionFile> {
    return call("flow_path", { source, id, version, folder });
  }

  readFlow(source: SourceId, id: string, version: string, file?: string): Promise<string> {
    return call("read_flow", { source, id, version, file });
  }

  readPublished(source: SourceId, id: string, version: string, revision: string): Promise<string> {
    return call("read_published", { source, id, version, revision });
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
    return call("write_flow", { source, opened, id, version, text, mode, folder, seen, base });
  }

  pickFolder(): Promise<string | null> {
    return call("pick_folder");
  }

  importFile(): Promise<ImportedFile | null> {
    return call("import_file");
  }

  exportFile(suggestedName: string, text: string): Promise<string | null> {
    return call("export_file", { suggestedName, text });
  }
}

export const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
