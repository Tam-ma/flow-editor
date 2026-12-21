import { expect, type Page } from "@playwright/test";
import { changeFolder } from "./settings.ts";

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

/** Publishes a next version of the shared flow that this checkout does not have, and lists again. */
export async function onlyThere(page: Page) {
  await expect(page.getByTestId("flow-sample.tidy")).toBeVisible();
  await page.evaluate(() => {
    const { __memoryHost: host } = window as unknown as {
      __memoryHost: {
        files: Map<string, string>;
        published: Set<string>;
        publishedTexts: Map<string, string>;
        next: { folder?: string };
      };
    };
    const dir = "/memory/versions/shared/sample.tidy";
    const doc = JSON.parse(host.files.get(`${dir}/2.0.0.json`) as string);
    doc.version = "2.1.0";
    doc.changelog = "Counts what it found.";
    doc.stages.push({ ...doc.stages[1], stage_id: "count" });
    host.published.add(`${dir}/2.1.0.json`);
    host.publishedTexts.set(`${dir}/2.1.0.json`, `${JSON.stringify(doc, null, 2)}\n`);
    host.next.folder = "/memory/versions";
  });
  await changeFolder(page, "flows");
  await page.getByRole("button", { name: "Put this message away" }).click();
  await expect(page.getByTestId("flow-sample.tidy")).toBeVisible();
}
