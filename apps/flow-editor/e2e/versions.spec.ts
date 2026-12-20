import { expect, test } from "@playwright/test";
import { onlyThere, openSheet, openTidy, versionsPage } from "./versions.ts";

test("compares two versions, and marks what breaks callers", async ({ page }) => {
  await openTidy(page);
  await versionsPage(page, "history");
  await page.getByRole("button", { name: "What changed in 2.0.0" }).click();
  await expect(page.getByTestId("verdict")).toContainText("need a major version");
  await expect(page.getByTestId("change").first()).toContainText("Breaks callers");
  await page.getByTestId("compare-inline").click();
  await expect(page.getByTestId("text-diff")).toContainText('"version": "2.0.0"');
  await page.getByTestId("compare-before").selectOption("1.0.0");
  await page.getByTestId("compare-after").selectOption("1.1.1");
  await expect(page.getByTestId("changes")).toContainText("Step share was added");
});

test("draws both versions in one graph, told apart without colours", async ({ page }) => {
  await openTidy(page);
  await versionsPage(page, "history");
  await page.getByRole("button", { name: "What changed in 2.0.0" }).click();
  const graph = page.getByTestId("graph-diff");
  const gone = graph.getByTestId("node-note");
  await expect(gone.locator(".step-mark")).toContainText("−");
  await expect(gone).toHaveCSS("border-top-style", "dashed");
  const label = graph.locator(".route-label").filter({ hasText: /^−/ }).first();
  await expect(label).toBeVisible();
  // Only a route that stayed the same is as grey as its line.
  await expect(label).not.toHaveClass(/faded/);
  // So is the way to the end it took, when nothing else goes there with it.
  await expect(graph.locator('[data-id="end-lane"] path').first()).toHaveCSS(
    "stroke-dasharray",
    "6px, 4px",
  );
  await graph.getByTestId("node-end").hover();
  await expect(page.getByRole("tooltip")).toContainText("− next: note");
  await page.getByRole("button", { name: /Step note was removed/ }).click();
  await expect(gone).toHaveClass(/selected/);
  // The graph of the flow itself keeps its own choice and has no marks.
  await page.getByTestId("tab-graph").click();
  await expect(page.locator(".step-mark")).toHaveCount(0);
});

test("goes back as a new version, and writes it on save only", async ({ page }) => {
  await openTidy(page);
  await versionsPage(page, "history");
  await page.getByRole("button", { name: "Go back to 1.1.0" }).click();
  const dialog = page.getByRole("dialog");
  // The window behind the question does not act meanwhile.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Go back to 1.1.0" }).click();
  await dialog.getByLabel("Changelog note").fill("Records again.");
  await dialog.getByRole("button", { name: "Make 3.0.0" }).click();
  await expect(page.getByTestId("flow-version")).toHaveText("v3.0.0");
  const path = "/memory/versions/shared/sample.tidy/3.0.0.json";
  const written = () =>
    page.evaluate(
      (p) =>
        (
          window as unknown as { __memoryHost: { files: Map<string, string> } }
        ).__memoryHost.files.get(p) ?? null,
      path,
    );
  expect(await written()).toBeNull();
  await page.getByTestId("save").click();
  await expect.poll(written).toContain("Records again.");
});

test("finds who a major version leaves behind, and updates them", async ({ page }) => {
  await openTidy(page);
  await versionsPage(page, "callers");
  await expect(page.getByTestId("callers")).toContainText("2.0.0 leaves 3 of 4 callers behind");
  await page.getByRole("button", { name: "Update both" }).click();
  await expect(page.getByTestId("note")).toContainText("sample.digest 1.1.1");
  await expect(page.getByTestId("caller-desktop-sample.digest")).toContainText("not saved");
  await expect(page.getByTestId("flow-id")).toHaveText("sample.tidy");
});

test("shows a playbook's own versions, its pack's, and the gateways for them", async ({ page }) => {
  await openSheet(page);
  await versionsPage(page, "history");
  await expect(page.locator("[data-version]")).toHaveCount(2);
  await page.getByTestId("scope-file").check();
  await expect(page.locator("[data-version]")).toHaveCount(3);
  await versionsPage(page, "releases");
  await expect(page.getByRole("row").nth(1)).toContainText("0.2.0");
});

test("shows a version that is only on origin/main like the others", async ({ page }) => {
  await page.goto("/?seed=versions");
  await onlyThere(page);
  await page.getByTestId("flow-sample.tidy").click();
  await versionsPage(page, "history");
  const last = page.locator('[data-version="2.1.0"]');
  await expect(last).toContainText("not in this checkout");
  await expect(last).toContainText("Counts what it found.");
  await page.getByRole("button", { name: "What changed in 2.1.0" }).click();
  await expect(page.getByTestId("changes")).toContainText("Step count was added");
});

for (const size of [
  { width: 1100, height: 680 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test(`the list of flows says what is not published, whole, at ${size.width}x${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openTidy(page);
    const badge = page.getByTestId("flow-sample.tidy").getByTestId("flow-state");
    await badge.scrollIntoViewIfNeeded();
    await expect(badge).toHaveText("not published");
    const list = (await page.getByTestId("flow-list").boundingBox())!;
    const b = (await badge.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(list.x + list.width);
    expect(await badge.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
    // However far the list is scrolled, a heading is there as a whole.
    for (const top of [0, 7, 15, 40, 90]) {
      await page.getByTestId("flow-list").evaluate((e, y) => e.scrollTo(0, y), top);
      const cut = await page.getByTestId("flow-list").evaluate((e) => {
        const box = e.getBoundingClientRect();
        return [...e.querySelectorAll(".flow-group")]
          .map((g) => g.getBoundingClientRect())
          .filter((g) => g.top < box.top - 0.5 && g.bottom > box.top + 0.5).length;
      });
      expect(cut, `scrolled by ${top}`).toBe(0);
    }
  });
}
