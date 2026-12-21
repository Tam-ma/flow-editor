import type { Host, MemoryReleaseSeed } from "@flow-editor/ui";
import { emptyHost, seededHost, versionsHost } from "./seed.ts";

/**
 * The in-memory host, with made-up flows and a made-up updater: for `vite dev` and the end-to-end
 * tests, never in the packaged app (`__MEMORY_HOST__`, see vite.config.ts).
 */
export function memoryHost(query: URLSearchParams): Host {
  const seed = query.get("seed");
  // Each is called by its own name: nothing is looked up by what the address says.
  const memory =
    seed === "versions" ? versionsHost() : seed === "none" ? emptyHost() : seededHost();
  // Playwright reaches the in-memory host to answer pickers and read what was saved, and says
  // before the page runs what the made-up updater has to say.
  const w = window as unknown as { __memoryHost: typeof memory; __release?: MemoryReleaseSeed };
  w.__memoryHost = memory;
  if (w.__release) memory.release.reseed(w.__release);
  return memory;
}
