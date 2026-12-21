import { expect, type Page, test } from "@playwright/test";
import { changedReview, openFlow, openRunPanel, recordRun, seed, setNext } from "./flows.ts";

/** Runs of the simulated runner. Each says so on the page. */

const status = (page: Page) => page.getByTestId("run-status");

/** Changes the runner of the page's in-memory host. */
const setRunner = (page: Page, to: Record<string, unknown>) =>
  page.evaluate((change) => {
    const { __memoryHost: host } = window as unknown as { __memoryHost: { runner: object } };
    Object.assign(host.runner, change);
  }, to);

const chooseProject = async (page: Page) => {
  await setNext(page, { project: "/projects/sample" });
  await page.getByTestId("pick-project").click();
  await expect(page.getByText("/projects/sample")).toBeVisible();
};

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
  await chooseProject(page);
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
  // As slow as a double click may be: the run is at its next pause by then.
  await page.getByTestId("order-step").dblclick({ delay: 65 });
  await page.waitForTimeout(300);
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
  // The graph shows it on the version it is of.
  await expect(page.getByTestId("run-misfit")).toContainText("it ran 1.3.0");
  await expect(page.getByTestId("run-mark-any")).toHaveCount(0);
  await page.getByTestId("version-select").selectOption("1.3.0");
  await expect(page.getByTestId("run-mark-any")).toContainText("≠");
  await expect(page.getByTestId("run-mark-note")).toHaveClass(/absent/);
});

test("a stand-in result makes a step fail, and an undeclared result is noted", async ({ page }) => {
  await page.getByTestId("mode-sandbox").click();
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Finished");
  await expect(page.getByTestId("ran-listing-1")).toContainText("not declared");
  await page.getByTestId("run-back").click();
  await page.getByTestId("mode-dry-run").click();
  await chooseProject(page);
  await page.getByTestId("add-stand-in").selectOption("scan");
  await page.getByLabel("Outcome for scan").selectOption("failed");
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Finished");
  await expect(page.getByTestId("ran-scan-1")).toContainText("failed · as set for this run");
  await expect(page.getByTestId("run-mark-rejected")).toBeVisible();
  await expect(page.getByTestId("run-mark-any")).toHaveCount(0);
});

test("undo in the outputs of a stand-in undoes what was typed, not the flow", async ({ page }) => {
  await page.getByTestId("side-inspector").click();
  await page.getByLabel("Title", { exact: true }).fill("Changed here");
  await page.getByTestId("side-run").click();
  await chooseProject(page);
  await page.getByTestId("add-stand-in").selectOption("scan");
  await page.getByLabel("Outcome for scan").selectOption("found");
  const outputs = page.getByLabel("Outputs for scan");
  await outputs.click();
  await page.keyboard.type('{"count": 9');
  await expect(outputs).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByTestId("run")).toBeDisabled();
  await expect(page.getByTestId("save-stand-ins")).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(outputs).not.toHaveValue('{"count": 9');
  await expect(page.getByTestId("flow-title")).toHaveText("Changed here");
});

test("says in the graph that it is simulated, also with the panel hidden", async ({ page }) => {
  await page.getByTestId("mode-sandbox").click();
  await page.getByTestId("run-steps").click();
  await expect(status(page)).toHaveText("Paused");
  await page.locator("#inspector-toggle").click();
  await expect(page.getByTestId("run-panel")).toBeHidden();
  await expect(page.getByTestId("run-mark-scan")).toBeVisible();
  await expect(page.getByTestId("graph-simulated")).toContainText("Simulated");
});

test("shows the results of a run on its own version only", async ({ page }) => {
  await page.getByTestId("mode-sandbox").click();
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Finished");
  await expect(page.getByTestId("run-mark-scan")).toBeVisible();
  await page.getByTestId("version-select").selectOption("1.3.0");
  await expect(page.getByTestId("run-misfit")).toContainText("it ran 1.2.0");
  await expect(page.getByTestId("run-mark-scan")).toHaveCount(0);
  await expect(page.getByTestId("graph-simulated")).toHaveCount(0);
});

test("a runner that hangs after the flow has ended can be aborted", async ({ page }) => {
  await setRunner(page, { hangs: true });
  await page.getByTestId("mode-sandbox").click();
  await page.getByTestId("run").click();
  await expect(status(page)).toHaveText("Finished");
  await expect(page.getByTestId("run-lingers")).toBeVisible();
  await page.getByTestId("order-abort").click();
  await expect(page.getByTestId("order-abort")).toHaveCount(0);
  await expect(page.getByTestId("run-back")).toContainText("New run");
});

test("a recording of many steps is read and replayed with the window in use", async ({ page }) => {
  const line = (i: number) =>
    JSON.stringify({
      type: i % 2 ? "stage.finished" : "stage.started",
      flowId: "sample.review",
      flowVersion: "1.2.0",
      stageId: "scan",
      outcome: "found",
    });
  const text = Array.from({ length: 10_002 }, (_, i) => line(i)).join("\n");
  await setNext(page, { recording: { path: "/recordings/long.jsonl", text } });
  await page.getByTestId("mode-replay").click();
  // The longest the page was held up, from here to the comparison.
  await page.evaluate(() => {
    const w = window as unknown as { longest: number };
    w.longest = 0;
    let last = performance.now();
    setInterval(() => {
      const now = performance.now();
      w.longest = Math.max(w.longest, now - last);
      last = now;
    }, 10);
  });
  await page.getByTestId("pick-recording").click();
  await expect(page.getByTestId("recording-about")).toContainText("5001 steps");
  await page.getByTestId("run").click();
  await expect(page.getByTestId("diff-summary")).toContainText("differences");
  // Of 5,001 steps, as many as fit a look are drawn.
  await expect(page.getByTestId("run-body").getByRole("row")).toHaveCount(503);
  const longest = await page.evaluate(() => (window as unknown as { longest: number }).longest);
  expect(longest).toBeLessThan(1000);
});

for (const letters of ["the usual", "wide"]) {
  test(`the tab bar has room for all it says in the smallest window, in ${letters} letters`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 680 });
    if (letters === "wide") {
      await page.evaluate(() =>
        document.documentElement.style.setProperty("--sans", "Verdana, 'DejaVu Sans', sans-serif"),
      );
    }
    await page.getByTestId("mode-sandbox").click();
    await page.getByTestId("run-steps").click();
    await expect(status(page)).toHaveText("Paused");
    const whole = async () => {
      const out = await page.locator(".tabbar").evaluate((bar) => {
        const box = bar.getBoundingClientRect();
        const all = [...bar.querySelectorAll<HTMLElement>("button, [role=note], .run-going-name")]
          .map((el) => ({ el, r: el.getBoundingClientRect() }))
          .filter(({ r }) => r.width > 0);
        const name = (el: HTMLElement) => el.dataset.testid ?? el.textContent ?? "";
        return [
          ...all
            .filter(({ r }) => r.left < box.left || r.right > box.right)
            .map(({ el }) => `${name(el)} is outside`),
          ...all
            .filter(({ el }) => el.scrollWidth > el.clientWidth + 1)
            .map(({ el }) => `${name(el)} is cut`),
          ...all.flatMap((a, i) =>
            all
              .slice(i + 1)
              .filter(({ r }) => r.left < a.r.right - 0.5 && a.r.left < r.right - 0.5)
              .map(({ el }) => `${name(a.el)} is on ${name(el)}`),
          ),
        ];
      });
      expect(out).toEqual([]);
    };
    // The graph's own tools, with both side panels open.
    await expect(page.getByTestId("graph-simulated")).toBeVisible();
    await expect(page.getByTestId("tab-versions")).toBeVisible();
    await expect(page.getByTestId("add-step")).toBeVisible();
    await whole();
    // The Versions view has the whole width, says which run is going, and can stop it.
    await page.getByTestId("tab-versions").click();
    await expect(page.getByTestId("run-going")).toContainText("sample.review 1.2.0");
    await whole();
    await page.getByTestId("run-going").getByRole("button", { name: "Show" }).click();
    await expect(status(page)).toHaveText("Paused");
    await page.getByTestId("tab-versions").click();
    await page.getByTestId("run-going").getByRole("button", { name: "Stop" }).click();
    await expect(page.getByTestId("run-going")).toHaveCount(0);
  });
}

test("says so when the checkout has no runner", async ({ page }) => {
  await page.evaluate(() => {
    const { __memoryHost: host } = window as unknown as {
      __memoryHost: { runner: { status: unknown } };
    };
    host.runner.status = {
      state: "missing",
      why: "This Desktop folder has no flow runner yet. Flows can be edited and checked, but not run.",
      issue: "Tam-ma/tamma-desktop#963",
    };
  });
  await page.getByTestId("side-inspector").click();
  await page.getByTestId("side-run").click();
  await expect(page.getByTestId("no-runner")).toContainText("Tam-ma/tamma-desktop#963");
  await expect(page.getByTestId("run")).toHaveCount(0);
  await expect(page.getByTestId("simulated")).toHaveCount(0);
});
