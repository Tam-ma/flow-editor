import type { ContractFile, SourceId } from "@flow-editor/core";
import {
  type FlowEntry,
  type Host,
  HostError,
  type HostErrorKind,
  type ImportedFile,
  type Settings,
  type WriteMode,
} from "@flow-editor/ui";
import { invoke } from "@tauri-apps/api/core";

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

const settingsOf = (s: Partial<Settings> | null): Settings => ({ checkouts: s?.checkouts ?? {} });

/** The host inside the app: every call is a Rust command (src-tauri/src/lib.rs). */
export class TauriHost implements Host {
  readonly kind = "tauri" as const;

  /** Tells the host the window is drawn, which the installer check in CI waits for. */
  ready(): Promise<void> {
    return call("app_ready");
  }

  async loadSettings(): Promise<Settings> {
    return settingsOf(await call<Partial<Settings> | null>("load_settings"));
  }

  checkCheckout(source: SourceId, folder: string): Promise<string> {
    return call("check_checkout", { source, folder });
  }

  async setCheckout(source: SourceId, folder: string): Promise<Settings> {
    return settingsOf(await call<Partial<Settings> | null>("set_checkout", { source, folder }));
  }

  readContract(source: SourceId): Promise<ContractFile[]> {
    return call("read_contract", { source });
  }

  listFlows(source: SourceId): Promise<FlowEntry[]> {
    return call("list_flows", { source });
  }

  flowPath(source: SourceId, id: string, version: string): Promise<string> {
    return call("flow_path", { source, id, version });
  }

  readFlow(source: SourceId, id: string, version: string): Promise<string> {
    return call("read_flow", { source, id, version });
  }

  writeFlow(
    source: SourceId,
    checkout: string,
    id: string,
    version: string,
    text: string,
    mode: WriteMode,
  ): Promise<string> {
    return call("write_flow", { source, checkout, id, version, text, mode });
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
