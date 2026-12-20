import "@xyflow/react/dist/style.css";
import "@flow-editor/ui/styles.css";
import { App, type Host, type MemoryReleaseSeed, type Tab } from "@flow-editor/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { emptyHost, seededHost, versionsHost } from "./seed.ts";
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
    seed === "versions" ? versionsHost() : seed === "none" ? emptyHost() : seededHost();
  // Playwright reaches the in-memory host to answer pickers and read what was saved, and says
  // before the page runs what the made-up updater has to say.
  const w = window as unknown as { __memoryHost: typeof memory; __release?: MemoryReleaseSeed };
  w.__memoryHost = memory;
  if (w.__release) memory.release.reseed(w.__release);
  host = memory;
}

const tab = query.get("tab") as Tab | null;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App host={host} initialTab={tab ?? "graph"} onReady={onReady} />
  </StrictMode>,
);
