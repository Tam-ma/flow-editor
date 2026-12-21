import { expect, type Page, test } from "@playwright/test";
import {
  asPaused,
  asSandbox,
  liteFirstRun,
  liteNoneNamed,
  liteNotAvailable,
  liteOffline,
  liteRun,
  liteToGet,
  openLite,
  setNext,
  toolsFailed,
  toolsGetting,
} from "./flows.ts";

/** Lite's Run tab. The runs are played from what its real runner wrote for the made-up pack. */

const status = (page: Page) => page.getByTestId("run-status");

test("a run pauses, steps and is aborted, shown on the playbook's graph", async ({ page }) => {
  await openLite(page, { run: "paused-aborted", code: 3 });
  await expect(page.getByTestId("run-program")).toHaveText("From its release");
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

test("a release with no runner for this computer says only that, and offers to try again", async ({
  page,
}) => {
  await openLite(page, { status: liteNotAvailable });
  const note = page.getByTestId("no-runner");
  await expect(note).toContainText("This version's runner isn't available.");
  // Why, only under Details, which opens.
  await expect(note.getByText("on Windows")).toBeHidden();
  await note.getByText("Details").click();
  await expect(note.getByText("Not available for this version on Windows.")).toBeVisible();
  await expect(note.locator("pre")).toHaveCount(0);
  await expect(page.getByTestId("pick-runner")).toHaveCount(0);
  await expect(page.getByTestId("look-again")).toHaveText("Try again");
  await expect(page.getByTestId("run")).toHaveCount(0);
});

test("the version the flows name is downloaded as the Run tab opens, saying its size and how far, then it runs", async ({
  page,
}) => {
  await openLite(page, {
    status: liteToGet,
    run: "dry-run",
    release: { downloads: [0, 30_000_000, 30_000_000, 30_000_000, 73_968_833] },
  });
  const getting = page.getByTestId("runner-getting");
  await expect(getting).toContainText("Getting this version's runner, once, 74 MB");
  await expect(getting.getByRole("progressbar")).toHaveAttribute("value", "30000000");
  await expect(getting).toContainText("41%");
  await expect(page.getByTestId("get-runner")).toHaveCount(0);
  await expect(page.getByTestId("run")).toHaveCount(0);
  await expect(page.getByTestId("run-program")).toHaveText("From its release");
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Finished");
});

test("a download that fails says why plainly, and is tried again only when asked", async ({
  page,
}) => {
  await openLite(page, {
    status: liteToGet,
    run: "dry-run",
    release: { getFails: "GitHub cannot be reached" },
  });
  const note = page.getByTestId("no-runner");
  await expect(note).toContainText("This version's runner could not be downloaded.");
  // What the computer said, only under Details.
  await expect(note.getByText("GitHub cannot be reached")).toBeHidden();
  await note.getByText("Details").click();
  await expect(note.getByText("GitHub cannot be reached")).toBeVisible();
  await expect(page.getByTestId("get-again")).toHaveText("Try again");
  await page.evaluate(() => {
    const { __memoryHost: host } = window as unknown as {
      __memoryHost: { runner: { lite: { getFails?: string } } };
    };
    host.runner.lite.getFails = undefined;
  });
  await page.getByTestId("get-again").click();
  await expect(page.getByTestId("run-program")).toHaveText("From its release");
});

test("with no internet and nothing kept, it says the internet is needed once", async ({ page }) => {
  await openLite(page, { status: liteOffline });
  await expect(page.getByTestId("no-runner")).toContainText(
    "Lite test runs need the internet once to get this version's runner.",
  );
  await expect(page.getByTestId("look-again")).toHaveText("Try again");
  await expect(page.getByTestId("get-runner")).toHaveCount(0);
});

test("flows that name no Lite runner yet say so, run nothing, and offer no other", async ({
  page,
}) => {
  await openLite(page, { status: liteNoneNamed });
  await expect(page.getByTestId("no-runner")).toContainText(
    "These flows don't name a Lite runner yet.",
  );
  await expect(page.getByTestId("pick-runner")).toHaveCount(0);
  await expect(page.getByTestId("run")).toHaveCount(0);
  await expect(page.getByTestId("simulated")).toHaveCount(0);
});

test("an older release's first run gets its tools first, saying how much and how far, then runs", async ({
  page,
}) => {
  await openLite(page, {
    status: liteFirstRun(),
    run: "dry-run",
    tools: [toolsGetting, toolsGetting, toolsGetting, { state: "ready" }],
  });
  await page.getByTestId("run").click();
  const tools = page.getByTestId("lite-tools");
  await expect(tools).toContainText("Getting Lite's runner tools (once, about 80 MB)");
  await expect(tools.getByRole("progressbar")).toHaveAttribute("value", String(164_000_000));
  await expect(tools).toContainText("about 40%");
  await expect(status(page)).toHaveText("Finished");
  await expect(tools).toHaveCount(0);
});

test("tools that could not be got say so plainly, with npm's words under Details", async ({
  page,
}) => {
  await openLite(page, { status: liteFirstRun(), run: "dry-run", tools: [toolsFailed] });
  await page.getByTestId("run").click();
  const failed = page.getByTestId("lite-tools-failed");
  await expect(failed).toContainText("Lite's runner tools could not be downloaded.");
  await expect(failed.getByText("ENOTFOUND", { exact: false }).first()).toBeHidden();
  await failed.getByText("Details").click();
  await expect(failed.getByText("npm error code ENOTFOUND", { exact: false })).toBeVisible();
  await expect(page.getByTestId("tools-again")).toHaveText("Try again");
  await expect(status(page)).toHaveCount(0);
});
