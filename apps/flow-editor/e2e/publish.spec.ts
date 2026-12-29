import { expect, type Page, test } from "@playwright/test";
import { act, findings, openDraftPack } from "./publishing.ts";
import { NEXT, releaseSays } from "./release.ts";

/** The in-memory host acts out the publish: nothing is checked, and nothing leaves the page. */

const dialog = (page: Page) => page.getByTestId("publish");

test.beforeEach(async ({ page }) => {
  await openDraftPack(page);
});

test("a pack is published: checked, shown, confirmed, and opened", async ({ page }) => {
  await page.getByTestId("publish-open").click();
  await expect(page.getByTestId("publish-note-sample-pack")).toHaveValue("Fold slowly");
  await page.getByTestId("publish-summary").fill("slower folds");
  await page.getByTestId("publish-check").click();
  await expect(page.getByTestId("plan")).toContainText("flow/lite-sample-pack-1.1.1");
  await expect(page.getByTestId("plan")).toContainText("lite/sample-pack@1.1.1: slower folds");
  await expect(page.getByTestId("plan")).toBeHidden();
  await expect(page.getByTestId("sends")).toContainText("doesn't merge it");
  await page.getByTestId("publish-yes").click();
  await expect(page.getByTestId("opened")).toContainText("people merge it on GitHub");
  await expect(dialog(page).getByRole("button", { name: "See pull request #7" })).toBeVisible();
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

test("the question before a restart fits the smallest window, however long its points are", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  await releaseSays(page, { latest: NEXT });
  await openDraftPack(page);
  const [first] = findings.found.findings;
  await act(page, {
    found: {
      ...findings.found,
      findings: Array.from({ length: 8 }, (_, i) => ({
        ...first,
        message: `${i} ${"W".repeat(200)}`,
      })),
    },
  });
  await page.getByTestId("publish-open").click();
  await page.getByTestId("publish-check").click();
  await expect(dialog(page)).toHaveAttribute("data-state", "confirm");
  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Restart to update" }).click();
  const question = page.getByRole("dialog", { name: "Close the editor to update?" });
  await expect(question.getByRole("listitem")).toHaveCount(9);
  for (const name of ["Close anyway", "Go back"]) {
    await expect(question.getByRole("button", { name })).toBeInViewport({ ratio: 1 });
  }
  await expect(question.getByRole("heading")).toBeInViewport({ ratio: 1 });
  // The keyboard reaches the end of the list, and the buttons stay where they are.
  await expect(question.getByRole("button", { name: "Go back" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("End");
  await expect(question.getByRole("listitem").last()).toBeInViewport({ ratio: 1 });
  await expect(question.getByRole("button", { name: "Go back" })).toBeInViewport({ ratio: 1 });
});
