import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import {
  changedReview,
  crowded,
  long,
  nobodyKnows,
  openFlow,
  openRunPanel,
  recordRun,
  seed,
  setNext,
} from "./flows.ts";
import {
  act,
  deployed,
  deployFailed,
  deploying,
  openDraftPack,
  openTidyWithEngine,
  refused,
  waiting,
} from "./publishing.ts";
import { onlyThere, openSheet, openTidy, versionsPage } from "./versions.ts";

/**
 * Full-window screenshots for the pull request (`pnpm screenshots`), at the two window sizes
 * the owner uses. Written to a folder of docs/screenshots for each pull request.
 */
const OUT = fileURLToPath(new URL("../../../docs/screenshots/", import.meta.url));
const SIZES = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
];
/** The smallest the window gets, for the views whose layout depends on the room. */
const SMALLEST = { width: 1100, height: 680 };

async function open(page: Page, id: string, engine = 1) {
  await page.goto("/");
  // The format-2 sample needs the assumed engine 2.
  await page.getByTestId("engine").selectOption(String(engine));
  await page.getByTestId(`flow-${id}`).click();
  await expect(page.getByTestId("flow-id")).toHaveText(id);
}

async function shot(page: Page, name: string, folder: string) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  // Show the inspector from its top, not wherever the last edit scrolled it.
  for (const el of await page.getByTestId("inspector").all()) {
    await el.evaluate((e) => e.scrollTo(0, 0));
  }
  await page.mouse.move(0, height - 1);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}${folder}/${name}-${width}x${height}.png` });
}

for (const size of SIZES) {
  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test("split view, whole flow, panels open and collapsed", async ({ page }) => {
      await open(page, "sample.review", 2);
      await page.getByTestId("tab-split").click();
      await expect(page.getByTestId("node-scan")).toBeVisible();
      await shot(page, "split-panels-open", "layout-polish");
      await page.getByRole("button", { name: "Hide the sidebar" }).click();
      await page.getByRole("button", { name: "Hide the inspector" }).click();
      await shot(page, "split-panels-collapsed", "layout-polish");
    });

    test("a long condition, whole in the tip and in the inspector", async ({ page }) => {
      await open(page, "sample.review", 2);
      await page.getByTestId("tab-split").click();
      await page.getByTestId("step-item-any").click();
      await expect(page.getByLabel("case 1 when")).toBeVisible();
      await page.getByTestId("inspector").evaluate((el) => el.scrollTo(0, 0));
      await page.getByRole("button", { name: "any: steps.scan.output.count > 0" }).focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("tooltip")).toContainText("steps.scan.output.count > 0");
      await shot(page, "split-condition", "layout-polish");
    });
  });
}

for (const size of [...SIZES, SMALLEST]) {
  test.describe(`dense flows at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test("28 steps: names from its start on, a whole name on hover, and nearer", async ({
      page,
    }) => {
      await seed(page, long);
      await openFlow(page, long.id);
      await page.getByRole("button", { name: "Dismiss" }).click();
      await page.getByTestId("node-step_04").hover();
      await expect(page.getByRole("tooltip")).toBeVisible();
      const { width, height } = size;
      const out = (name: string) => `${OUT}layout-polish/${name}-${width}x${height}.png`;
      await page.screenshot({ path: out("long-flow-fitted") });
      await page.getByTestId("node-step_14").click();
      for (let i = 0; i < 6; i++) await page.getByRole("button", { name: "Zoom in" }).click();
      await shot(page, "long-flow-nearer", "layout-polish");
    });

    test("a branch with 14 cases", async ({ page }) => {
      await seed(page, crowded);
      await openFlow(page, crowded.id);
      await page.getByRole("button", { name: "Dismiss" }).click();
      await shot(page, "crowded-branch", "layout-polish");
    });
  });
}

for (const size of SIZES) {
  test.describe(`runs at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });
    const folder = "run-debug";

    const start = async (page: Page) => {
      await seed(page, changedReview);
      await openFlow(page, "sample.review");
      await page.getByTestId("version-select").selectOption("1.2.0");
      await expect(page.getByTestId("flow-version")).toHaveText("v1.2.0");
      await page.getByRole("button", { name: "Dismiss" }).click();
      await openRunPanel(page);
    };

    test("paused at a breakpoint, and finished", async ({ page }) => {
      await start(page);
      await setNext(page, { project: "/Users/owner/projects/sample-project" });
      await page.getByTestId("pick-project").click();
      await page.getByTestId("breakpoint-note").click();
      await shot(page, "ready", folder);
      await page.getByTestId("run").click();
      await expect(page.getByTestId("run-status")).toHaveText("Paused");
      await shot(page, "paused", folder);
      await page.locator("#inspector-toggle").click();
      await expect(page.getByTestId("graph-simulated")).toBeVisible();
      await shot(page, "paused-panel-hidden", folder);
      await page.locator("#inspector-toggle").click();
      await page.getByTestId("order-resume").click();
      await expect(page.getByTestId("run-status")).toHaveText("Finished");
      await page.getByTestId("ran-share-2").click();
      await shot(page, "finished", folder);
      await page.getByTestId("run-tab-events").click();
      await shot(page, "events", folder);
    });

    test("stand-in results", async ({ page }) => {
      await start(page);
      await setNext(page, { project: "/Users/owner/projects/sample-project" });
      await page.getByTestId("pick-project").click();
      await page.getByTestId("add-stand-in").selectOption("ask");
      await page.getByLabel("Outcome for ask").selectOption("rejected");
      await page.getByLabel("Outputs for ask").fill('{"answer": "not yet"}');
      await page.getByTestId("add-stand-in").selectOption("scan");
      await page.getByLabel("Outcome for scan").selectOption("found");
      await page.getByLabel("Outputs for scan").fill('{"count": 9');
      await shot(page, "stand-ins", folder);
    });

    test("a replay compared", async ({ page }) => {
      await start(page);
      await setNext(page, {
        recording: { path: "/Users/owner/recordings/sample-review.jsonl", text: await recordRun() },
      });
      await page.getByTestId("mode-replay").click();
      await page.getByTestId("pick-recording").click();
      await page.getByTestId("replay-against").selectOption("1.3.0");
      await shot(page, "replay-ready", folder);
      await page.getByTestId("run").click();
      await expect(page.getByTestId("diff-summary")).toContainText("differences");
      await page.getByTestId("run-part-0").click();
      await expect(page.getByTestId("run-mark-any")).toContainText("≠");
      await shot(page, "replay-comparison", folder);
    });

    test("a replay of a recording that was cut off", async ({ page }) => {
      await start(page);
      const lines = (await recordRun()).split("\n");
      const text = [...lines.slice(0, -5), '{"type":"stage.fin'].join("\n");
      await setNext(page, { recording: { path: "/Users/owner/recordings/cut-off.jsonl", text } });
      await page.getByTestId("mode-replay").click();
      await page.getByTestId("pick-recording").click();
      await page.getByTestId("run").click();
      await expect(page.getByTestId("diff-summary")).toContainText("incomplete");
      await shot(page, "replay-incomplete", folder);
    });

    test("no runner in the checkout", async ({ page }) => {
      await start(page);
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
      await expect(page.getByTestId("no-runner")).toBeVisible();
      await shot(page, "no-runner", folder);
    });
  });
}

for (const size of [...SIZES, SMALLEST]) {
  test.describe(`sources and versions at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });
    const FOLDER = "flows-checkout";

    test("a Lite playbook, as a draft and as a published version", async ({ page }) => {
      await page.goto("/");
      await page.getByTestId("source-lite").click();
      await page.getByTestId("part-paper-plane").click();
      await page.getByTestId("tab-split").click();
      await expect(page.getByTestId("flow-id")).toContainText("paper-plane");
      await shot(page, "lite-split", FOLDER);
      await page.getByTestId("step-list").locator("li").first().click();
      await shot(page, "lite-step", FOLDER);
      await page.getByTestId("version-select").selectOption("1.1.0");
      await expect(page.getByTestId("published-note")).toBeVisible();
      await page.getByTestId("tab-graph").click();
      await shot(page, "lite-published", FOLDER);
      await page.getByTestId("new-version").click();
      await page.getByTestId("part-quick-card").click();
      await page.getByLabel("Title").fill("Sample: make a better card");
      await page.getByTestId("part-paper-plane").click();
      await expect(page.getByTestId("raise-note")).toBeVisible();
      await shot(page, "lite-new-version", FOLDER);
    });

    test("Desktop's old folder, and the question when nobody knows what is published", async ({
      page,
    }) => {
      await page.goto("/");
      await nobodyKnows(page);
      await openFlow(page, "sample.repos.list");
      await page.getByLabel("Title").fill("List the sample repositories twice");
      await shot(page, "desktop-unknown", FOLDER);
      await page.getByTestId("save").click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot(page, "desktop-unknown-save", FOLDER);
    });
  });
}

for (const size of [...SIZES, SMALLEST]) {
  test.describe(`publishing at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });
    const FOLDER = "publish";
    const check = async (page: Page) => {
      await page.getByTestId("publish-open").click();
      await expect(page.getByTestId("publish-check")).toBeEnabled();
    };

    test("the draft, the question before anything is sent, and what becomes of it", async ({
      page,
    }) => {
      await openDraftPack(page);
      await check(page);
      await shot(page, "draft", FOLDER);
      await page.getByTestId("publish-check").click();
      await expect(page.getByTestId("publish-yes")).toBeVisible();
      await shot(page, "confirm", FOLDER);
      await page.getByTestId("publish-yes").click();
      await expect(page.getByTestId("opened")).toBeVisible();
      for (const [name, then, says] of [
        ["pull-request", waiting, "In use: 1.1.0"],
        ["deploying", deploying, "Still deploying"],
        ["deployed", deployed, "In use"],
        ["deploy-failed", deployFailed, "gateway did not read"],
      ] as const) {
        await act(page, then);
        await page.getByRole("button", { name: "Look again" }).click();
        await expect(page.getByTestId("where-sample-pack-production")).toContainText(says);
        await shot(page, name, FOLDER);
      }
    });

    test("a publish that failed after the yes, and one on hold", async ({ page }) => {
      await openDraftPack(page);
      await act(page, { leaves: true });
      await check(page);
      await page.getByTestId("publish-check").click();
      await page.getByTestId("publish-yes").click();
      await expect(page.getByTestId("unfinished")).toBeVisible();
      await shot(page, "failed", FOLDER);

      await openDraftPack(page);
      const why = "Publishing Lite flows is on hold for now: this is a made-up reason.";
      await act(page, { holds: [{ folder: "lite", why }] });
      await page.getByTestId("publish-open").click();
      await expect(page.getByTestId("held")).toBeVisible();
      await shot(page, "on-hold", FOLDER);
    });

    test("the callers that a version leaves behind", async ({ page }) => {
      await openTidyWithEngine(page);
      await check(page);
      await page.getByTestId("publish-caller-sample.digest").getByRole("button").click();
      await expect(page.getByTestId("publish-also-sample.digest")).toBeChecked();
      await page.getByTestId("publish-behind").scrollIntoViewIfNeeded();
      await shot(page, "callers", FOLDER);
    });

    test("the checks at work, and a problem they found", async ({ page }) => {
      await openDraftPack(page);
      await act(page, { pauseMs: 1500, ...refused });
      await page.evaluate(() => {
        const { __memoryHost: host } = window as unknown as {
          __memoryHost: { publisher: { before: object[] } };
        };
        host.publisher.before.unshift({
          state: "working",
          step: "check",
          said: "+ cargo run -p tamma-brain-flows -- versions --base origin/main",
        });
      });
      await check(page);
      await page.getByTestId("publish-check").click();
      await expect(page.getByTestId("publish-said")).toContainText("cargo");
      await shot(page, "checking", FOLDER);
      await expect(page.getByTestId("publish-failed")).toBeVisible();
      await shot(page, "refused", FOLDER);
    });
  });
}

for (const size of [...SIZES, SMALLEST]) {
  test.describe(`flow history at ${size.width}x${size.height}`, () => {
    test.use({ viewport: size });
    const FOLDER = "versions";
    const still = async (page: Page, name: string) => {
      const { width, height } = size;
      await page.mouse.move(0, height - 1);
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${OUT}${FOLDER}/${name}-${width}x${height}.png` });
    };

    test("history, comparison, rollback and callers of a shared flow", async ({ page }) => {
      await openTidy(page);
      await versionsPage(page, "history");
      await still(page, "history");
      await page.getByRole("button", { name: "What changed in 2.0.0" }).click();
      await expect(page.getByTestId("verdict")).toContainText("major");
      await still(page, "compare-graph");
      await page.getByTestId("compare-before").selectOption("1.0.0");
      await still(page, "compare-graph-far");
      await page.getByTestId("compare-before").selectOption("1.1.1");
      await page.getByRole("button", { name: /Step note was removed/ }).click();
      await still(page, "compare-graph-step");
      await page.getByTestId("compare-side").click();
      await still(page, "compare-side");
      await page.getByTestId("compare-inline").click();
      await still(page, "compare-inline");
      await versionsPage(page, "callers");
      await expect(page.getByTestId("caller-brain-sample-build")).toBeVisible();
      await still(page, "callers");
      await versionsPage(page, "releases");
      await still(page, "releases-unknown");
      await versionsPage(page, "history");
      await page.getByRole("button", { name: "Go back to 1.1.0" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await still(page, "rollback");
    });

    test("a version that is only on origin/main, and a save that is refused", async ({ page }) => {
      await page.goto("/?seed=versions");
      await onlyThere(page);
      await page.getByTestId("flow-sample.tidy").click();
      await versionsPage(page, "history");
      await still(page, "history-origin");
      await page.getByTestId("tab-graph").click();
      await page.getByLabel("Version", { exact: true }).fill("1.1.2");
      await page.getByTestId("save").click();
      await expect(page.getByRole("dialog")).toContainText("1.1.2 is not enough");
      await still(page, "save-refused");
    });

    test("a run that is going, with all panels open and beside a comparison", async ({ page }) => {
      await seed(page, changedReview);
      await openFlow(page, "sample.review");
      await page.getByRole("button", { name: "Dismiss" }).click();
      await openRunPanel(page);
      await page.getByTestId("mode-sandbox").click();
      await page.getByTestId("run-steps").click();
      await expect(page.getByTestId("run-status")).toHaveText("Paused");
      await still(page, "run-panels");
      await versionsPage(page, "compare");
      await expect(page.getByTestId("run-going")).toBeVisible();
      await still(page, "run-compare");
    });

    test("the versions of a playbook, and the gateways that run them", async ({ page }) => {
      await openSheet(page);
      await versionsPage(page, "history");
      await still(page, "playbook-history");
      await page.getByTestId("scope-file").check();
      await page.getByRole("button", { name: "What changed in 1.1.1" }).click();
      await still(page, "pack-compare");
      await versionsPage(page, "releases");
      await still(page, "releases");
    });
  });
}
