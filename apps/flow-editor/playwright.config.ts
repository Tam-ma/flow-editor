import { defineConfig, devices } from "@playwright/test";

/** Another port when two checkouts run their tests at once. */
const port = Number(process.env.E2E_PORT ?? 4173);

/** End-to-end tests against the Vite build, with the in-memory host. */
export default defineConfig({
  testDir: "e2e",
  testIgnore: "**/screenshots.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${port}`,
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: {
    command: `pnpm build:e2e && pnpm preview --port ${port}`,
    port,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
