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
