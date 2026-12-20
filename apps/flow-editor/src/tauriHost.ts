import type { SourceId } from "@flow-editor/core";
import type { FlowEntry, Host, ImportedFile, Settings } from "@flow-editor/ui";
import { invoke } from "@tauri-apps/api/core";

/** The host inside the app: every call is a Rust command (src-tauri/src/lib.rs). */
export class TauriHost implements Host {
  readonly kind = "tauri" as const;

  listFlows(source: SourceId, checkout: string): Promise<FlowEntry[]> {
    return invoke("list_flows", { source, checkout });
  }

  flowPath(source: SourceId, checkout: string, id: string, version: string): Promise<string> {
    return invoke("flow_path", { source, checkout, id, version });
  }

  readFile(path: string): Promise<string> {
    return invoke("read_file", { path });
  }

  writeFile(path: string, text: string): Promise<void> {
    return invoke("write_file", { path, text });
  }

  pickFolder(): Promise<string | null> {
    return invoke("pick_folder");
  }

  importFile(): Promise<ImportedFile | null> {
    return invoke("import_file");
  }

  exportFile(suggestedName: string, text: string): Promise<string | null> {
    return invoke("export_file", { suggestedName, text });
  }

  async loadSettings(): Promise<Settings> {
    const s = await invoke<Partial<Settings> | null>("load_settings");
    return { checkouts: s?.checkouts ?? {} };
  }

  saveSettings(settings: Settings): Promise<void> {
    return invoke("save_settings", { settings });
  }
}

export const inTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
