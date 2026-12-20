import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";

/**
 * Full-window screenshots for the pull request (`pnpm screenshots`), at the two window sizes
 * the owner uses. Written to docs/screenshots/pr2.
 */
const OUT = fileURLToPath(new URL("../../../docs/screenshots/pr2/", import.meta.url));
const SIZES = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
];

async function open(page: Page, id: string, engine = 1) {
  await page.goto("/");
  // The format-2 sample needs the assumed engine 2.
  await page.getByTestId("engine").selectOption(String(engine));
  await page.getByTestId(`flow-${id}`).click();
  await expect(page.getByTestId("flow-id")).toHaveText(id);
}

async function shot(page: Page, name: string) {
  const { width, height } = page.viewportSize() ?? { width: 0, height: 0 };
  // Show the inspector from its top, not wherever the last edit scrolled it.
  await page.getByTestId("inspector").evaluate((el) => el.scrollTo(0, 0));
  await page.mouse.move(0, height - 1);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}${name}-${width}x${height}.png` });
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
      await expect(page.getByLabel("Id")).toHaveValue("find");
      await shot(page, "split-sample-selected");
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
