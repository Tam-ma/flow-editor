import "@xyflow/react/dist/style.css";
import "@flow-editor/ui/styles.css";
import { App, type Host, type Tab } from "@flow-editor/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { seededHost } from "./seed.ts";
import { inTauri, TauriHost } from "./tauriHost.ts";

let host: Host;
if (inTauri()) host = new TauriHost();
else {
  const memory = seededHost();
  // Playwright reaches the in-memory host to answer pickers and read what was saved.
  (window as unknown as { __memoryHost: typeof memory }).__memoryHost = memory;
  host = memory;
}

const tab = new URLSearchParams(window.location.search).get("tab") as Tab | null;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App host={host} initialTab={tab ?? "graph"} />
  </StrictMode>,
);
