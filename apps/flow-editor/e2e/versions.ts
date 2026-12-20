import { expect, type Page } from "@playwright/test";

/** Opens the window on the made-up flows with a history, at one of them. */
export async function openTidy(page: Page) {
  await page.goto("/?seed=versions");
  await page.getByTestId("flow-sample.tidy").click();
  await expect(page.getByTestId("flow-id")).toHaveText("sample.tidy");
}

export async function openSheet(page: Page) {
  await page.goto("/?seed=versions");
  await page.getByTestId("source-lite").click();
  await page.getByTestId("part-one-sheet").click();
  await expect(page.getByTestId("flow-id")).toContainText("one-sheet");
}

/** Opens a page of the Versions view. */
export async function versionsPage(
  page: Page,
  name: "history" | "compare" | "callers" | "releases",
) {
  await page.getByTestId("tab-versions").click();
  await page.getByTestId(`versions-${name}`).click();
  await expect(page.getByTestId(name)).toBeVisible();
}
