import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { crowded, long, openFlow, seed } from "./flows.ts";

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

async function shot(page: Page, name: string, folder = "pr2") {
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

    test("graph view of project.repos.discover", async ({ page }) => {
      await open(page, "project.repos.discover");
      await expect(page.getByTestId("node-report")).toBeVisible();
      await shot(page, "graph-discover");
    });

    test("split view of the v2 sample with a step selected", async ({ page }) => {
      await open(page, "project.review.sample", 2);
      await page.getByTestId("tab-split").click();
      await page.getByTestId("step-item-find").click();
      await expect(page.getByLabel("Id", { exact: true })).toHaveValue("find");
      await shot(page, "split-sample-selected");
    });

    test("split view, whole flow, panels open and collapsed", async ({ page }) => {
      await open(page, "project.review.sample", 2);
      await page.getByTestId("tab-split").click();
      await expect(page.getByTestId("node-find")).toBeVisible();
      await shot(page, "split-panels-open", "layout-polish");
      await page.getByRole("button", { name: "Hide the sidebar" }).click();
      await page.getByRole("button", { name: "Hide the inspector" }).click();
      await shot(page, "split-panels-collapsed", "layout-polish");
    });

    test("a long condition, whole in the tip and in the inspector", async ({ page }) => {
      await open(page, "project.review.sample", 2);
      await page.getByTestId("tab-split").click();
      await page.getByTestId("step-item-any").click();
      await expect(page.getByLabel("case 1 when")).toBeVisible();
      await page.getByTestId("inspector").evaluate((el) => el.scrollTo(0, 0));
      await page.getByRole("button", { name: "any: steps.find.output.count > 0" }).focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("tooltip")).toBeVisible();
      await shot(page, "split-condition", "layout-polish");
    });

    test("issues panel with a loosened floor", async ({ page }) => {
      await open(page, "project.repos.discover");
      await page.getByTestId("node-find").click();
      await page.getByLabel("max_depth").fill("9");
      await page.getByLabel("max_entries").fill("80000");
      await expect(page.getByTestId("loosened-max_depth")).toBeVisible();
      await page.getByRole("spinbutton", { name: "max_depth" }).blur();
      await shot(page, "issues-loosened-floor");
    });

    test("a contract file in the checkout that cannot be used", async ({ page }) => {
      await page.goto("/");
      await page.evaluate(() => {
        const host = (
          window as unknown as {
            __memoryHost: { files: Map<string, string>; next: { folder?: string } };
          }
        ).__memoryHost;
        host.files.set(
          "/memory/tamma-desktop/crates/tamma-workflows/flows/flow-catalog.v1.json",
          '{ "source": "desktop", "version": "1", "actions": [',
        );
        host.next.folder = "/memory/tamma-desktop";
      });
      await page.getByTestId("change-checkout").click();
      await expect(page.getByTestId("contract-error")).toBeVisible();
      await page.getByRole("button", { name: "Dismiss" }).click();
      await page.getByTestId("flow-project.repos.discover").click();
      await expect(page.getByTestId("node-report")).toBeVisible();
      await shot(page, "contract-error", "checkout-contract");
      await page.getByLabel("Title").fill("Find the repositories");
      await page.getByTestId("save").click();
      await expect(page.getByTestId("note")).toContainText("not checked");
      await shot(page, "saved-not-checked", "checkout-contract");
    });

    test("the note naming the bundled copies", async ({ page }) => {
      await open(page, "project.repos.discover");
      await shot(page, "stub-note", "checkout-contract");
    });

    test("JSON view with a lint marker", async ({ page }) => {
      await open(page, "project.review.sample", 2);
      await page.getByLabel("max_steps").fill("500");
      await page.getByTestId("tab-json").click();
      await page.getByRole("button", { name: /Issue loosened-floor/ }).click();
      await expect(page.locator(".cm-lintRange-error").first()).toBeVisible();
      await shot(page, "json-lint-marker");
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
