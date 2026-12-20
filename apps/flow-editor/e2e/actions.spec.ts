import { expect, type Page, test } from "@playwright/test";
import { browse, entry } from "./actions.ts";

/** The texts in `root` that are cut off, or lie over another one. */
const misplaced = (page: Page, root: string) =>
  page.locator(root).evaluate((el) => {
    const bad: string[] = [];
    const box = el.getBoundingClientRect();
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const seen: { text: string; rects: DOMRect[] }[] = [];
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const text = n.textContent?.trim();
      // What is folded away under Details, and the raw entry in it, are not on screen.
      if (!text || n.parentElement?.closest("details > :not(summary), [aria-hidden]")) continue;
      // A heading stays over the rows that are scrolled under it.
      if (n.parentElement?.closest(".al-group")) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0);
      if (rects.some((r) => r.left < box.left - 1 || r.right > box.right + 1)) bad.push(text);
      for (const other of seen) {
        const over = rects.some((a) =>
          other.rects.some(
            (b) =>
              Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 4,
          ),
        );
        if (over) bad.push(`${text} / ${other.text}`);
      }
      seen.push({ text, rects });
    }
    return { bad, texts: seen.length };
  });

async function allInPlace(page: Page, root: string, atLeast: number) {
  const { bad, texts } = await misplaced(page, root);
  expect(texts).toBeGreaterThan(atLeast);
  expect(bad).toEqual([]);
}

for (const width of [1100, 1440]) {
  test(`every name, level and description fits at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await browse(page);
    // The longest name of a level.
    await entry(page, "sample.kites.lend").click();
    await allInPlace(page, ".al-scroll", 60);
    await allInPlace(page, ".action-page", 6);
    await entry(page, "sample.paper.fold").click();
    await allInPlace(page, ".action-page", 20);
    await page.getByTestId("actions-close").click();
    await page.getByTestId("pick-action").click();
    await page.getByTestId("show-all").click();
    await allInPlace(page, ".pick-panel .al-scroll", 60);
    await page.keyboard.press("Escape");
    await page.getByTestId("add-step").click();
    await page.getByTestId("show-all").click();
    await allInPlace(page, ".add-panel .al-scroll", 60);
  });
}

test("adds an action with the keyboard alone, and Escape goes back to where it was", async ({
  page,
}) => {
  await browse(page);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("actions")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("action-search")).toBeFocused();
  await page.keyboard.type("wind");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("add-action")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("action-search")).toHaveValue("wind");
  await expect(page.getByTestId("action-search")).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("actions-close")).toBeHidden();
  await expect(page.getByTestId("step-list").locator("li")).toHaveCount(5);
  await page.getByRole("button", { name: /undo/i }).click();
  await expect(page.getByTestId("step-list").locator("li")).toHaveCount(4);
});

test("half an id that is being typed is taken when the view opens, and not lost", async ({
  page,
}) => {
  await browse(page);
  await page.getByTestId("actions-close").click();
  await page.getByLabel("Id", { exact: true }).fill("papers");
  await page.getByTestId("actions").click();
  await expect(page.getByTestId("action-search")).toBeFocused();
  await page.getByTestId("actions-close").click();
  await expect(page.getByTestId("step-item-papers")).toBeVisible();
});
