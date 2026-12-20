import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Tauri serves the build from disk and points `tauri dev` at the dev server.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
  build: { target: "es2022", chunkSizeWarningLimit: 2000 },
});
