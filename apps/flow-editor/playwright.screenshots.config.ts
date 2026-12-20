import { defineConfig } from "@playwright/test";
import base from "./playwright.config.ts";

/** Full-window screenshots for the PR, written to docs/screenshots/pr2. */
export default defineConfig({
  ...base,
  testIgnore: undefined,
  testMatch: "**/screenshots.spec.ts",
  fullyParallel: false,
  retries: 0,
  reporter: "list",
});
