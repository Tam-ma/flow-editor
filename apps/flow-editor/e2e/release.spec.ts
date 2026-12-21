import { expect, test } from "@playwright/test";
import { openFlow } from "./flows.ts";
import {
  NEXT,
  openSettings,
  releaseBusy,
  releaseSays,
  restarts,
  settingsDialog,
} from "./release.ts";

test("a version found when the editor opens is downloaded, and installs on a restart", async ({
  page,
}) => {
  await releaseSays(page, { latest: NEXT });
  await page.goto("/");
  const note = page.getByTestId("update-note");
  await expect(note).toContainText("Version 0.2.0 is ready");
  await note.getByRole("button", { name: "Restart to update" }).click();
  await expect.poll(() => restarts(page)).toBe(1);
});

test("the restart waits for unsaved changes, says why, and goes on once they are saved", async ({
  page,
}) => {
  await releaseSays(page, { latest: NEXT });
  await page.goto("/");
  await openFlow(page, "sample.review");
  await page.getByLabel("Title").fill("Changed");
  const note = page.getByTestId("update-note");
  await note.getByRole("button", { name: "Restart to update" }).click();
  await expect(note).toContainText(
    "Waiting to restart: sample.review 1.2.0 has unsaved changes. It restarts by itself once that is done.",
  );
  expect(await restarts(page)).toBe(0);
  await page.getByTestId("save").click();
  await expect.poll(() => restarts(page)).toBe(1);
});

test("text typed and not written yet holds the restart too, until the box is emptied", async ({
  page,
}) => {
  await releaseSays(page, { latest: NEXT });
  await page.goto("/");
  await openFlow(page, "sample.review");
  const box = page.getByLabel("new parameter").first();
  await box.fill("made_up");
  const note = page.getByTestId("update-note");
  await note.getByRole("button", { name: "Restart to update" }).click();
  await expect(note).toContainText("A box you are typing in has text that is not written yet.");
  expect(await restarts(page)).toBe(0);
  await box.fill("");
  await expect.poll(() => restarts(page)).toBe(1);
});

test("the owner can choose not to restart while it waits", async ({ page }) => {
  await releaseSays(page, { latest: NEXT });
  await page.goto("/");
  await releaseBusy(page, "a publish is under way");
  const note = page.getByTestId("update-note");
  await note.getByRole("button", { name: "Restart to update" }).click();
  await expect(note).toContainText("A publish is under way.");
  await note.getByRole("button", { name: "Don't restart" }).click();
  await expect(note).toContainText("Restart the editor to update");
  await releaseBusy(page, null);
  await page.waitForTimeout(500);
  expect(await restarts(page)).toBe(0);
});

test("Settings › About checks when asked, and says what it found", async ({ page }) => {
  await page.goto("/");
  await openSettings(page);
  const about = page.getByTestId("about");
  await expect(about).toContainText("This is the newest version.");
  await page.evaluate((next) => {
    const w = window as unknown as { __memoryHost: { release: { latest: unknown } } };
    w.__memoryHost.release.latest = next;
  }, NEXT);
  await about.getByRole("button", { name: "Check for updates" }).click();
  await expect(about).toContainText("Version 0.2.0 is ready.");
  await expect(about).toContainText(NEXT.notes);
  await page.keyboard.press("Escape");
  await expect(settingsDialog(page)).toBeHidden();
});

test("the note on the system's warning shows the first time, and again from Settings", async ({
  page,
}) => {
  await releaseSays(page, { firstRun: true, system: "windows" });
  await page.goto("/");
  const note = page.getByTestId("first-run");
  await expect(note).toContainText("Windows protected your PC");
  await note.getByRole("button", { name: "Got it" }).click();
  await expect(note).toBeHidden();
  await openSettings(page);
  await page.getByRole("button", { name: "The system's warning when it first opened" }).click();
  await expect(note).toContainText("More info, then Run anyway");
});
