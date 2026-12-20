import { expect, type Page, test } from "@playwright/test";
import { changedReview, openFlow, openRunPanel, recordRun, seed, setNext } from "./flows.ts";

/** Runs of the simulated runner. Each says so on the page. */

const status = (page: Page) => page.getByTestId("run-status");

test.beforeEach(async ({ page }) => {
  await seed(page, changedReview);
  await openFlow(page, "sample.review");
  await page.getByTestId("version-select").selectOption("1.2.0");
  await expect(page.getByTestId("flow-version")).toHaveText("v1.2.0");
  await openRunPanel(page);
});

test("a dry run against a chosen project, from start to finish", async ({ page }) => {
  await expect(page.getByTestId("simulated")).toContainText("No step really runs");
  await expect(page.getByTestId("run")).toBeDisabled();
  await setNext(page, { project: "/projects/sample" });
  await page.getByTestId("pick-project").click();
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Finished");
  await expect(page.getByTestId("simulated")).toContainText("No step really ran");
  await expect(page.getByTestId("run-mark-scan")).toHaveAttribute("data-status", "finished");
  await expect(page.getByTestId("run-mark-share")).toContainText("2×");
  await expect(page.getByTestId("run-mark-rejected")).toHaveCount(0);
  await page.getByTestId("ran-scan-1").click();
  await expect(page.getByTestId("step-detail")).toContainText("max_entries");
  await expect(page.getByTestId("step-detail")).toContainText('"count": 3');
  await page.getByTestId("run-back").click();
  await expect(page.getByTestId("run-item")).toContainText("approved");
  await expect(page.getByTestId("run-item")).toContainText("simulated");
});

test("a breakpoint set in the graph, a step, and on to the end", async ({ page }) => {
  await page.getByTestId("mode-sandbox").click();
  await page.getByTestId("breakpoint-listing").click();
  await expect(page.getByTestId("breakpoint-listing")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByLabel("Clear the breakpoint before listing")).toBeVisible();
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Paused");
  await expect(page.getByTestId("run-mark-listing")).toHaveAttribute("data-status", "paused");
  await expect(page.getByTestId("ran-listing-1")).toHaveAttribute("aria-expanded", "true");
  await page.getByTestId("order-step").dblclick();
  await expect(page.getByTestId("run-mark-note")).toHaveAttribute("data-status", "paused");
  await expect(page.getByTestId("run-mark-listing")).toHaveAttribute("data-status", "finished");
  await page.getByTestId("order-resume").click();
  await expect(status(page)).toHaveText("Finished");
});

test("an abort at a pause: the paused step did not run", async ({ page }) => {
  await page.getByTestId("mode-sandbox").click();
  await page.getByTestId("run-steps").click();
  await expect(status(page)).toHaveText("Paused");
  await page.getByTestId("order-abort").click();
  await expect(status(page)).toHaveText("Aborted");
  await expect(page.getByTestId("ran-scan-1")).toContainText("did not run");
  await expect(page.getByTestId("order-resume")).toHaveCount(0);
});

test("a replay against an edited version shows where it goes another way", async ({ page }) => {
  await setNext(page, {
    recording: { path: "/recordings/sample-review.jsonl", text: await recordRun() },
  });
  await page.getByTestId("mode-replay").click();
  await page.getByTestId("pick-recording").click();
  await expect(page.getByTestId("replay-version")).toHaveValue("1.2.0");
  await page.getByTestId("run").click();
  await expect(page.getByTestId("diff-summary")).toHaveText("No difference");
  await page.getByTestId("run-back").click();

  await page.getByTestId("mode-replay").click();
  await page.getByTestId("replay-version").selectOption("1.3.0");
  await page.getByTestId("run").click();
  await expect(page.getByTestId("diff-summary")).toContainText("differences");
  await expect(page.getByTestId("diff-any-1")).toHaveAttribute("data-kind", "outcome");
  await expect(page.getByTestId("diff-note-1")).toHaveAttribute("data-kind", "only-a");
  await expect(page.getByTestId("diff-run")).toContainText("rejected");
  await expect(page.getByTestId("run-mark-any")).toContainText("≠");
});

test("a stand-in result makes a step fail, and an undeclared result is noted", async ({ page }) => {
  await page.getByTestId("mode-sandbox").click();
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Finished");
  await expect(page.getByTestId("ran-listing-1")).toContainText("not declared");
  await page.getByTestId("run-back").click();
  await page.getByTestId("mode-sandbox").click();
  await page.getByTestId("add-stand-in").selectOption("scan");
  await page.getByLabel("Outcome for scan").selectOption("failed");
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Finished");
  await expect(page.getByTestId("ran-scan-1")).toContainText("failed · scripted");
  await expect(page.getByTestId("run-mark-rejected")).toBeVisible();
  await expect(page.getByTestId("run-mark-any")).toHaveCount(0);
});

test("says so when the checkout has no runner", async ({ page }) => {
  await page.evaluate(() => {
    const { __memoryHost: host } = window as unknown as {
      __memoryHost: { runner: { status: unknown } };
    };
    host.runner.status = {
      state: "missing",
      why: "This Desktop checkout has no flow runner yet. Flows can be edited and checked, but not run.",
      issue: "Tam-ma/tamma-desktop#963",
    };
  });
  await page.getByTestId("side-inspector").click();
  await page.getByTestId("side-run").click();
  await expect(page.getByTestId("no-runner")).toContainText("Tam-ma/tamma-desktop#963");
  await expect(page.getByTestId("run")).toHaveCount(0);
  await expect(page.getByTestId("simulated")).toHaveCount(0);
});
