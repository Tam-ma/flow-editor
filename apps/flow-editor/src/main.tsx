import "@xyflow/react/dist/style.css";
import "@flow-editor/ui/styles.css";
import { App, type GitHubSeed, type Host, type Tab } from "@flow-editor/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { emptyHost, githubHost, seededHost, versionsHost } from "./seed.ts";
import { inTauri, TauriHost } from "./tauriHost.ts";

const query = new URLSearchParams(window.location.search);

/** The states of the copy from GitHub that `?github=` can start in. */
const GITHUB: readonly GitHubSeed[] = [
  "first-run",
  "first-run-code",
  "copying",
  "up-to-date",
  "behind",
  "offline",
  "no-access",
  "signed-out",
  "fetch-failed",
];

let host: Host;
let onReady: (() => void) | undefined;
if (inTauri()) {
  const tauri = new TauriHost();
  host = tauri;
  onReady = () => void tauri.ready().catch(console.error);
} else {
  const seed = query.get("seed");
  const github = GITHUB.find((g) => g === query.get("github"));
  // Each is called by its own name: nothing is looked up by what the address says.
  const memory = github
    ? githubHost(github)
    : seed === "versions"
      ? versionsHost()
      : seed === "none"
        ? emptyHost()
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
