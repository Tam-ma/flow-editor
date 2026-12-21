import { expect, type Page, test } from "@playwright/test";
import { wideLetters } from "./flows.ts";
import { SCENES, type Scene } from "./scenes.ts";
import { faint, hovered, LEAST, type Seen, tooFew } from "./seen.ts";
import { pickSetting } from "./settings.ts";

type Mode = "light" | "dark";

/** What is hard to see in a scene, a line for each, and how much was measured for it. */
class Report {
  readonly lines = new Set<string>();
  readonly counted: Record<string, number>[] = [];

  add(when: string, seen: Seen) {
    for (const f of seen.faint)
      this.lines.add(`${when}: ${f.what} ${f.ratio} of ${f.need}, ${f.colors}, ${f.where}`);
    this.counted.push(seen.counted);
  }

  /** The same with the pointer on everything. */
  async point(page: Page, mode: Mode) {
    const seen = await hovered(page);
    this.add(`${mode}, pointer on it`, seen);
    for (const name of seen.still) this.lines.add(`${mode}: nothing under the pointer, ${name}`);
    for (const name of seen.lost)
      this.lines.add(`${mode}: not picked any more under the pointer, ${name}`);
  }

  /** How many of each kind, the least of all the times it was measured. */
  get least() {
    const all: Record<string, number> = {};
    for (const [kind, n] of this.counted.flatMap((c) => Object.entries(c)))
      all[kind] = Math.min(all[kind] ?? n, n);
    return all;
  }
}

async function measured(page: Page, scene: Scene) {
  const report = new Report();
  // The page follows the system while it is open.
  const change = async (mode: Mode) => {
    await page.emulateMedia({ colorScheme: mode });
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
  };
  await page.emulateMedia({ colorScheme: "light" });
  await scene.go(page);
  await change("light");
  report.add("light", await faint(page));
  await change("dark");
  report.add("dark", await faint(page));
  // The pointer and the focus last, as they move what the scene shows.
  await report.point(page, "dark");
  await change("light");
  await report.point(page, "light");
  // Nothing is dragged while the keyboard is used.
  await page.mouse.up();
  report.add("light", await faint(page, true));
  await change("dark");
  report.add("dark", await faint(page, true));
  expect([...report.lines]).toEqual([]);

  const { least } = report;
  const enough = Object.fromEntries(
    Object.entries(least).map(([kind, n]) => [kind, Math.ceil(n * 0.7)]),
  );
  const line = `"${scene.name}": ${JSON.stringify(enough)},`;
  expect(LEAST[scene.name], `add to seen.least.json: ${line}`).toBeDefined();
  expect(tooFew(scene.name, least), `measured: ${line}`).toEqual([]);
}

test.describe("everything can be seen, in both modes", () => {
  for (const scene of SCENES) test(scene.name, ({ page }) => measured(page, scene));
});

/** Scenes with the most that depends on how wide the letters are, which each system has its own. */
const WIDE = [
  "graph",
  "split",
  "lite-playbook",
  "lite-step",
  "versions-compare-graph",
  "exported",
  "tip-hover",
  "new-version",
  "run-graph",
  // Windows once measured a value fewer here: the inspector's fields grow with its letters, and
  // the step's routes, last in it, must stay in view.
  "fields-brain-json",
];

test.describe("the same in wide letters, as another system may have", () => {
  for (const scene of SCENES.filter((s) => WIDE.includes(s.name)))
    test(scene.name, async ({ page }) => {
      await wideLetters(page);
      await measured(page, scene);
    });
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

  test("are picked in the settings, and no longer follow the system", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    const html = page.locator("html");
    await pickSetting(page, "mode", "dark");
    await expect(html).toHaveAttribute("data-theme", "dark");
    await page.emulateMedia({ colorScheme: "dark" });
    await pickSetting(page, "mode", "light");
    await expect(html).toHaveAttribute("data-theme", "light");
    await pickSetting(page, "mode", "system");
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
    await pickSetting(page, "mode", "dark");
    await page.route("**/assets/*.js", (route) => route.abort());
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });
});
