import "@xyflow/react/dist/style.css";
import "@flow-editor/ui/styles.css";
import { App, type Host, type Tab } from "@flow-editor/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { brainHost, emptyHost, seededHost, versionsHost } from "./seed.ts";
import { inTauri, TauriHost } from "./tauriHost.ts";

const query = new URLSearchParams(window.location.search);

let host: Host;
let onReady: (() => void) | undefined;
if (inTauri()) {
  const tauri = new TauriHost();
  host = tauri;
  onReady = () => void tauri.ready().catch(console.error);
} else {
  const seed = query.get("seed");
  // Each is called by its own name: nothing is looked up by what the address says.
  const memory =
    seed === "versions"
      ? versionsHost()
      : seed === "none"
        ? emptyHost()
        : seed === "brain"
          ? brainHost()
          : seededHost();
  // Playwright reaches the in-memory host to answer pickers and read what was saved.
  (window as unknown as { __memoryHost: typeof memory }).__memoryHost = memory;
  host = memory;
}

const tab = query.get("tab") as Tab | null;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App host={host} initialTab={tab ?? "graph"} onReady={onReady} />
  </StrictMode>,
);
