import { expect, test } from "@playwright/test";
import { SCENES } from "./scenes.ts";
import { type Faint, faint } from "./seen.ts";

/** A line for each thing that is hard to see, to be read in the report. */
const lines = (mode: string, found: Faint[]) =>
  found.map((f) => `${mode}: ${f.what} ${f.ratio} of ${f.need}, ${f.colors}, ${f.where}`);

test.describe("everything can be seen, in both modes", () => {
  for (const scene of SCENES) {
    test(scene.name, async ({ page }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await scene.go(page);
      const html = page.locator("html");
      await expect(html).toHaveAttribute("data-theme", "light");
      const light = await faint(page);
      // The page follows the system while it is open.
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(html).toHaveAttribute("data-theme", "dark");
      const dark = await faint(page);
      // The focus last, as it moves what the scene shows.
      const darkFocus = await faint(page, true);
      await page.emulateMedia({ colorScheme: "light" });
      await expect(html).toHaveAttribute("data-theme", "light");
      const lightFocus = await faint(page, true);
      const all = new Set([
        ...lines("light", [...light, ...lightFocus]),
        ...lines("dark", [...dark, ...darkFocus]),
      ]);
      expect([...all]).toEqual([]);
    });
  }
});
