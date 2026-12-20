import type { Page } from "@playwright/test";
import { openFlow } from "./flows.ts";

/** Where the in-memory host has the made-up Brain flows. */
export const BRAIN = "/memory/flows/brain";

/** Opens the window on the made-up Brain flow whose newest version is not published. */
export async function openBuild(page: Page) {
  await page.goto("/");
  await page.getByTestId("source-brain").click();
  await openFlow(page, "sample-build");
}
