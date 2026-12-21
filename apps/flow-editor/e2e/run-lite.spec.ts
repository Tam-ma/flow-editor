import { expect, type Page, test } from "@playwright/test";
import {
  asPaused,
  asSandbox,
  liteNeeds,
  liteNotAvailable,
  liteRun,
  openLite,
  setNext,
} from "./flows.ts";

/** Lite's Run tab. The runs are played from what its real runner wrote for the made-up pack. */

const status = (page: Page) => page.getByTestId("run-status");

test("a run pauses, steps and is aborted, shown on the playbook's graph", async ({ page }) => {
  await openLite(page, { run: "paused-aborted", code: 3 });
  await expect(page.getByTestId("run-program")).toHaveText("Came with the editor");
  await expect(page.getByTestId("pick-project")).toHaveCount(0);
  await asPaused(page);
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Paused");
  await page.getByTestId("order-step").click();
  await expect(page.getByTestId("ran-fly-1")).toBeVisible();
  await expect(page.getByTestId("run-mark-fly")).toBeVisible();
  await page.getByTestId("order-resume").click();
  await expect(page.getByTestId("ran-judge-1")).toBeVisible();
  await page.getByTestId("order-abort").click();
  await expect(status(page)).toHaveText("Aborted");
  await expect(page.getByTestId("simulated")).toHaveCount(0);
});

test("a sandbox run with a result and the person's answer", async ({ page }) => {
  await openLite(page, { run: "sandbox" });
  await asSandbox(page);
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Finished");
  await expect(page.getByTestId("run-mark-shelve")).toBeVisible();
  await expect(page.getByTestId("ran-fly-1").locator(".run-sign")).toHaveText("✕");
  await expect(page.getByTestId("run-mark-show")).toHaveText("!");
});

test("a replay is compared with its recording", async ({ page }) => {
  await openLite(page, { run: "replay-differs", code: 1 });
  await setNext(page, { recording: { path: "/r/sandbox.jsonl", text: liteRun("sandbox") } });
  await page.getByTestId("mode-replay").click();
  await page.getByTestId("pick-recording").click();
  await page.getByTestId("run").click();
  await expect(page.getByTestId("diff-summary")).toContainText("difference");
});

test("the editor's own runner that is not whole offers only to try again", async ({ page }) => {
  await openLite(page, { status: liteNotAvailable });
  const note = page.getByTestId("no-runner");
  await expect(note).toContainText("This version's runner isn't available.");
  await expect(note).toContainText("Part of the editor is missing. Install the editor again.");
  // The path only under Details, which opens.
  await expect(note.getByText("node/node is missing.")).toBeHidden();
  await note.getByText("Details").click();
  await expect(note.getByText("node/node is missing.")).toBeVisible();
  await expect(note.locator("pre")).toHaveCount(0);
  await expect(page.getByTestId("pick-runner")).toHaveCount(0);
  await expect(page.getByTestId("look-again")).toHaveText("Try again");
  await expect(page.getByTestId("run")).toHaveCount(0);
});

test("what is missing in a developer folder is listed with its commands, and nothing is simulated", async ({
  page,
}) => {
  await openLite(page, { status: liteNeeds });
  await expect(page.getByTestId("runner-need")).toHaveCount(3);
  await expect(page.getByTestId("no-runner")).toContainText("worker-build --release");
  await expect(page.getByTestId("run")).toHaveCount(0);
  await expect(page.getByTestId("simulated")).toHaveCount(0);
});
