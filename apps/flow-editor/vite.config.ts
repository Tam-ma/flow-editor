import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** The app's Content-Security-Policy, as Tauri applies it to the packaged app. */
const csp: string = JSON.parse(
  readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8"),
).app.security.csp;

// Tauri serves the build from disk and points `tauri dev` at the dev server. The preview server
// (what the end-to-end tests load) sends the app's CSP, so the tests see what the app enforces.
//
// The in-memory host, with its made-up flows and made-up updater, is in `vite dev` and in the
// end-to-end tests' build (`--mode e2e`), never in the production build the app packages:
// `scripts/check-dist.ts` checks that.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  clearScreen: false,
  define: { __MEMORY_HOST__: JSON.stringify(mode !== "production") },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true, headers: { "Content-Security-Policy": csp } },
  build: { target: "es2022", chunkSizeWarningLimit: 2000 },
}));
