import { expect, test } from "@playwright/test";
import { openFlow } from "./flows.ts";
import { openSettings, pickSetting } from "./settings.ts";

test.describe("GitHub sign-in and app's own copy", () => {
  test("first run asks before reusing gh login, then shows copying progress", async ({ page }) => {
    await page.goto("/?github=first-run");
    const gate = page.getByTestId("gate");
    await expect(gate).toContainText("Sign in to GitHub");
    await expect(gate).toContainText("sample-owner");
    await expect(page.getByTestId("sign-in-code")).toHaveCount(0);

    await page.getByTestId("use-gh").click();
    await expect(page.getByTestId("copy-progress")).toBeVisible();
  });

  test("device-code flow shows the code when the build setting is enabled", async ({ page }) => {
    await page.goto("/?github=first-run-code");
    await page.getByTestId("sign-in-code").click();
    const box = page.getByTestId("device-code");
    await expect(box).toContainText("WDJB-MJHT");
    await expect(box).toContainText("Waiting for you to approve it on GitHub");
    await expect(box.getByRole("button", { name: "Copy the code" })).toBeVisible();
    await expect(box.getByRole("button", { name: "Open GitHub" })).toBeVisible();
  });

  test("behind copy updates to Up to date", async ({ page }) => {
    await page.goto("/?github=behind");
    await expect(page.getByTestId("copy-words")).toHaveText("3 new changes");
    await page.getByTestId("update").click();
    await expect(page.getByTestId("copy-words")).toHaveText("Up to date");
  });

  test("offline keeps the cached copy readable and editable", async ({ page }) => {
    await page.goto("/?github=offline");
    await expect(page.getByTestId("copy-words")).toHaveText("Offline");
    await expect(page.getByTestId("github-note")).toContainText("GitHub cannot be reached");
    await pickSetting(page, "engine", "2");
    await openFlow(page, "sample.review");
    // Published versions are read-only; creating a new version offline is editable and saveable.
    await page.getByTestId("new-version").click();
    await page.getByLabel("Title").fill("Edited while offline");
    await expect(page.getByTestId("save")).toBeEnabled();
  });

  test("signed out keeps cached copy readable and confirms before reusing gh login", async ({
    page,
  }) => {
    await page.goto("/?github=signed-out");
    await expect(page.getByTestId("copy-words")).toHaveText("Signed out");
    await expect(page.getByTestId("flow-sample.review")).toBeVisible();

    await page.getByTestId("status-sign-in").click();
    const confirm = page.getByRole("dialog", { name: "Sign in to GitHub" });
    await expect(confirm).toContainText("sample-owner");
    await confirm.getByRole("button", { name: "Yes, use sample-owner" }).click();
    await expect(page.getByTestId("copy-words")).toHaveText("Up to date");
  });

  test("Settings shows real GitHub controls, keeps dev folders collapsed, and opens Details", async ({
    page,
  }) => {
    await page.goto("/?github=up-to-date");
    const dialog = await openSettings(page);
    await expect(dialog.getByTestId("github-settings")).toContainText("sample-owner");
    await expect(dialog.getByTestId("github-sign-out")).toBeVisible();
    await expect(dialog.getByTestId("own-folders")).not.toHaveAttribute("open", "");
    await expect(dialog.getByTestId("own-copies")).toHaveCount(0);

    await dialog.getByTestId("github-details").click();
    const details = page.getByTestId("details");
    await expect(details).toContainText("5f3a9c2");
    await expect(details).toContainText("4b1d4b1d4b1d");
  });

  test("fetch failure shows warning banner and opens Details with fallback info", async ({
    page,
  }) => {
    await page.goto("/?github=fetch-failed");
    const note = page.getByTestId("github-note");
    await expect(note).toContainText("Lite's rules could not be downloaded");
    await note.getByRole("button", { name: "Details" }).click();
    const details = page.getByTestId("details");
    await expect(details).toContainText("The download was not the file expected");
    await expect(details).toContainText("71c0b3e");
  });

  test("plain browser mode without ?github= keeps existing behavior unchanged", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.getByTestId("flow-sample.review")).toBeVisible();
    await expect(page.getByTestId("copy-status")).toHaveCount(0);
    const dialog = await openSettings(page);
    await expect(dialog.getByTestId("github-slot")).toBeVisible();
  });
});
