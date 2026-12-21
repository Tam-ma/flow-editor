import type { GitHubSeed, Host, MemoryReleaseSeed } from "@flow-editor/ui";
import { emptyHost, githubHost, seededHost, versionsHost } from "./seed.ts";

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

/**
 * The in-memory host, with made-up flows and a made-up updater: for `vite dev` and the end-to-end
 * tests, never in the packaged app (`__MEMORY_HOST__`, see vite.config.ts).
 */
export function memoryHost(query: URLSearchParams): Host {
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
  // Playwright reaches the in-memory host to answer pickers and read what was saved, and says
  // before the page runs what the made-up updater has to say.
  const w = window as unknown as { __memoryHost: typeof memory; __release?: MemoryReleaseSeed };
  w.__memoryHost = memory;
  if (w.__release) memory.release.reseed(w.__release);
  return memory;
}
