import "@xyflow/react/dist/style.css";
import "@flow-editor/ui/styles.css";
import { App, type Host, type Tab } from "@flow-editor/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { memoryHost } from "./memory.ts";
import { inTauri, TauriHost } from "./tauriHost.ts";

const query = new URLSearchParams(window.location.search);
const root = createRoot(document.getElementById("root")!);

let host: Host | null = null;
let onReady: (() => void) | undefined;
if (inTauri()) {
  const tauri = new TauriHost();
  host = tauri;
  onReady = () => void tauri.ready().catch(console.error);
} else if (__MEMORY_HOST__) {
  // Not in the packaged app: its build leaves this out, and the made-up host with it. Here before
  // the page is loaded, for Playwright reaches it as soon as it is.
  host = memoryHost(query);
}

const tab = query.get("tab") as Tab | null;

root.render(
  <StrictMode>
    {host ? (
      <App host={host} initialTab={tab ?? "graph"} onReady={onReady} />
    ) : (
      <p className="not-in-app">Tamma Flow Editor runs as its installed app.</p>
    )}
  </StrictMode>,
);
