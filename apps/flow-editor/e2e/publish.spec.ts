import { expect, type Page, test } from "@playwright/test";
import { act, openDraftPack } from "./publishing.ts";

/** The in-memory host acts out the publish: nothing is checked, and nothing leaves the page. */

const dialog = (page: Page) => page.getByTestId("publish");

test.beforeEach(async ({ page }) => {
  await openDraftPack(page);
});

test("a pack is published: checked, shown, confirmed, and then followed", async ({ page }) => {
  await page.getByTestId("publish-open").click();
  await expect(page.getByTestId("publish-note-sample-pack")).toHaveValue("Fold slowly");
  await page.getByTestId("publish-summary").fill("slower folds");
  await page.getByTestId("publish-check").click();
  await expect(page.getByTestId("plan")).toContainText("flow/lite-sample-pack-1.1.1");
  await expect(page.getByTestId("plan")).toContainText("lite/sample-pack@1.1.1: slower folds");
  await expect(page.getByTestId("plan")).toBeHidden();
  await expect(page.getByTestId("sends")).toContainText("doesn't merge it");
  await page.getByTestId("publish-yes").click();
  await expect(page.getByTestId("merging")).toContainText("people do that on GitHub");
  await dialog(page).getByText("Details").click();
  await expect(page.getByTestId("merge-details")).toContainText("#7");
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId("publish-open")).toBeFocused();
});

test("the whole dialog is worked with the keyboard, and Escape leaves a publish going", async ({
  page,
}) => {
  await act(page, { before: [{ state: "working", step: "check", said: "+ cargo run" }] });
  await page.getByTestId("publish-open").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("publish-check")).toBeEnabled();
  // Tab stays inside.
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog(page).evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  await page.getByTestId("publish-check").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("publish-yes")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByTestId("publish-open")).toHaveText("Confirm…");
  await page.getByTestId("publish-open").click();
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("cancelled")).toBeVisible();
});
