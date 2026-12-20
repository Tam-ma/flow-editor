import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

/** Full-window screenshots for the PR, written to docs/screenshots. */
export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: ["**/screenshots.spec.ts", "**/*.pictures.ts"],
  fullyParallel: true,
  retries: 0,
  reporter: "list",
});
