import { expect, type Page, test } from "@playwright/test";
import { SCENES } from "./scenes.ts";
import { type Faint, faint, hovered } from "./seen.ts";

/** A line for each thing that is hard to see, to be read in the report. */
const lines = (mode: string, found: Faint[]) =>
  found.map((f) => `${mode}: ${f.what} ${f.ratio} of ${f.need}, ${f.colors}, ${f.where}`);

/** The same with the pointer on everything, and what does not answer the pointer. */
async function pointed(page: Page, mode: string) {
  const { faint: found, still } = await hovered(page);
  return [
    ...lines(`${mode}, pointer on it`, found),
    ...still.map((name) => `${mode}: nothing under the pointer, ${name}`),
  ];
}

test.describe("everything can be seen, in both modes", () => {
  for (const scene of SCENES) {
    test(scene.name, async ({ page }) => {
      await page.emulateMedia({ colorScheme: "light" });
      await scene.go(page);
      const html = page.locator("html");
      await expect(html).toHaveAttribute("data-theme", "light");
      const light = await faint(page);
      const lightPointed = scene.still ? [] : await pointed(page, "light");
      // The page follows the system while it is open.
      await page.emulateMedia({ colorScheme: "dark" });
      await expect(html).toHaveAttribute("data-theme", "dark");
      const dark = await faint(page);
      const darkPointed = scene.still ? [] : await pointed(page, "dark");
      // The focus last, as it moves what the scene shows.
      const darkFocus = await faint(page, true);
      await page.emulateMedia({ colorScheme: "light" });
      await expect(html).toHaveAttribute("data-theme", "light");
      const lightFocus = await faint(page, true);
      const all = new Set([
        ...lines("light", [...light, ...lightFocus]),
        ...lines("dark", [...dark, ...darkFocus]),
        ...lightPointed,
        ...darkPointed,
      ]);
      expect([...all]).toEqual([]);
    });
  }
});

test.describe("the colours chosen", () => {
  test("win over the system, before anything is drawn", async ({ page }) => {
    for (const [chosen, system] of [
      ["dark", "light"],
      ["light", "dark"],
    ] as const) {
      await page.emulateMedia({ colorScheme: system });
      // As the app's window gives it, and before any script of the page but its first.
      await page.addInitScript((mode) => {
        (window as unknown as { __MODE__: string }).__MODE__ = mode;
      }, chosen);
      await page.route("**/assets/*.js", (route) => route.abort());
      await page.goto("/");
      await expect(page.locator("html")).toHaveAttribute("data-theme", chosen);
      const [back, scheme] = await page.evaluate(() => {
        const s = getComputedStyle(document.documentElement);
        return [getComputedStyle(document.body).backgroundColor, s.colorScheme];
      });
      expect(scheme).toBe(chosen);
      const [r] = (back.match(/\d+/g) ?? []).map(Number);
      expect((r ?? 0) > 128).toBe(chosen === "light");
      await page.unroute("**/assets/*.js");
    }
  });

  test("are picked in the sidebar, and no longer follow the system", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    const html = page.locator("html");
    await page.getByTestId("mode").selectOption("dark");
    await expect(html).toHaveAttribute("data-theme", "dark");
    await page.emulateMedia({ colorScheme: "dark" });
    await page.getByTestId("mode").selectOption("light");
    await expect(html).toHaveAttribute("data-theme", "light");
    await page.getByTestId("mode").selectOption("system");
    await expect(html).toHaveAttribute("data-theme", "dark");
  });

  test("are there at once when the page is read again, whatever it was opened with", async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: "light" });
    // What the window says each time is what was chosen when it was made.
    await page.addInitScript(() => {
      (window as unknown as { __MODE__: string }).__MODE__ = "light";
    });
    await page.goto("/");
    await page.getByTestId("mode").selectOption("dark");
    await page.route("**/assets/*.js", (route) => route.abort());
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });
});
