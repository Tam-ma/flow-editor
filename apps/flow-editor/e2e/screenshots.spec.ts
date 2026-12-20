import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { crowded, long, nobodyKnows, openFlow, seed } from "./flows.ts";
import { openSheet, openTidy, versionsPage } from "./versions.ts";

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
  await page.getByTestId("inspector").evaluate((el) => el.scrollTo(0, 0));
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

    test("28 steps: plain shapes, a name on focus, and names when nearer", async ({ page }) => {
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
      await page.getByLabel("Title").fill("Sample: fold a better plane");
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
