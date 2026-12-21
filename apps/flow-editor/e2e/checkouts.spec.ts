import { expect, type Page, test } from "@playwright/test";
import { documentText, nobodyKnows, openFlow } from "./flows.ts";
import { closeSettings, openSettings } from "./settings.ts";

const PACK = "/memory/flows/lite/sample-pack";

const stored = (page: Page, path: string): Promise<string | undefined> =>
  page.evaluate(
    (p) =>
      (
        window as unknown as { __memoryHost: { files: Map<string, string> } }
      ).__memoryHost.files.get(p),
    path,
  );

async function openPlaybook(page: Page, id: string) {
  await page.goto("/");
  await page.getByTestId("source-lite").click();
  await page.getByTestId(`part-${id}`).click();
  await expect(page.getByTestId("flow-id")).toContainText(id);
}

/** Nothing is cut off by the window's edges, and nothing scrolls sideways. */
async function expectInside(page: Page, testIds: string[]) {
  const { width, height } = page.viewportSize()!;
  for (const id of testIds) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box, id).not.toBeNull();
    expect(box!.x, `${id} left`).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, `${id} right`).toBeLessThanOrEqual(width);
    expect(box!.y + box!.height, `${id} bottom`).toBeLessThanOrEqual(height);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    width,
  );
}

/** Each is whole in the title bar, not cut by the title's edge. */
async function expectNotCut(page: Page, testIds: string[]) {
  const edge = await page.locator(".title-block").boundingBox();
  for (const id of testIds) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box!.x + box!.width, id).toBeLessThanOrEqual(edge!.x + edge!.width + 0.5);
  }
}

for (const size of [
  { width: 1100, height: 680 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test("edits a Lite playbook in the graph, the inspector and the JSON, and saves it", async ({
      page,
    }) => {
      await openPlaybook(page, "quick-card");
      await expect((await openSettings(page)).getByTestId("place")).toHaveText(
        "Lite flows are read from lite.",
      );
      await closeSettings(page);
      const steps = page.getByTestId("step-list").locator("li");
      await expect(steps).toHaveCount(5);
      // The whole pack is checked, and saved: the one issue is in its other playbook.
      const issues = page.getByTestId("issues").locator(".issue");
      await expect(issues).toHaveCount(1);
      await expect(issues).toContainText("It does not say what it needs");
      await expect(issues.locator(".where")).toHaveText("paper-plane");
      await page.getByTestId("tab-split").click();
      // The JSON is at the playbook, not at the top of its pack.
      await expect(page.locator(".cm-content")).toContainText('"workflow_id": "quick-card"');
      const first = (await steps.first().getAttribute("data-testid"))!.replace("step-item-", "");
      await expect(page.getByTestId(`node-${first}`)).toBeVisible();
      await page.getByTestId(`node-${first}`).click();
      await expect(page.getByTestId("inspector").locator("h2")).toHaveText(first);
      await page.getByTestId("inspector").getByLabel("Title").fill("A changed step");
      await expect.poll(() => documentText(page)).toContain('"title": "A changed step"');
      await page.getByTestId("add-step").click();
      await page.getByTestId("action-step:work").click();
      await expect(steps).toHaveCount(6);
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(steps).toHaveCount(5);
      await expectInside(page, ["save", "inspector", "version-select", "graph"]);
      await page.getByTestId("save").click();
      // The playbook's version is published without the change.
      await page.getByRole("button", { name: "Raise it to 1.1.1 and save" }).click();
      await expect(page.getByTestId("note")).toContainText("Saved sample-pack 1.1.1");
      const pack = JSON.parse((await stored(page, `${PACK}/1.1.1.json`))!);
      expect(pack.workflows[1].stages[0].title).toBe("A changed step");
      expect(pack.workflows[1].version).toBe("1.1.1");
      expect(pack.workflows).toHaveLength(2);
    });

    test("keeps a published version as it is, and goes on as a new one", async ({ page }) => {
      await openPlaybook(page, "paper-plane");
      const before = await stored(page, `${PACK}/1.1.0.json`);
      await page.getByTestId("version-select").selectOption("1.1.0");
      await expect(page.getByTestId("published")).toBeVisible();
      await page.getByTestId("tab-json").click();
      await page.locator(".cm-content").click();
      await page.keyboard.type("x");
      await expect(page.getByTestId("stale")).toHaveCount(0);
      await expect(page.getByTestId("save")).toBeDisabled();
      await expect(page.getByTestId("add-step")).toBeDisabled();
      await expectInside(page, ["new-version", "published-note"]);
      await expectNotCut(page, ["version-select", "published"]);
      await page.getByTestId("new-version").click();
      await expect(page.getByTestId("version-select")).toHaveValue("1.1.2");
      await page.getByLabel("Title").fill("A better plane");
      // It is after the draft there is, so its playbook has a version of its own already.
      await expect(page.getByTestId("flow-version")).toHaveText("v1.1.2");
      await expect(page.getByTestId("raise-note")).toHaveCount(0);
      await page.getByTestId("save").click();
      await expect(page.getByTestId("note")).toContainText("Saved sample-pack");
      expect(await stored(page, `${PACK}/1.1.0.json`)).toBe(before);
    });

    test("keeps two drafts of a flow apart, and offers both", async ({ page }) => {
      await openPlaybook(page, "quick-card");
      const versions = page.getByTestId("version-select");
      for (const [made, title] of [
        ["1.1.2", "First draft"],
        ["1.1.3", "Second draft"],
      ] as const) {
        await versions.selectOption("1.1.0");
        await page.getByTestId("new-version").click();
        await expect(versions).toHaveValue(made);
        await page.getByLabel("Title").fill(title);
      }
      await expect(page.getByTestId("flow-id")).toContainText("quick-card");
      await expectNotCut(page, ["version-select"]);
      await versions.selectOption("1.1.2");
      await expect(page.getByLabel("Title")).toHaveValue("First draft");
      await page.getByTestId("part-paper-plane").click();
      await expect(versions).toHaveValue("1.1.2");
      await versions.selectOption("1.1.3");
      await page.getByTestId("part-quick-card").click();
      await expect(page.getByLabel("Title")).toHaveValue("Second draft");
    });

    test("asks, with the reason, before it replaces what may be published", async ({ page }) => {
      await page.goto("/");
      await nobodyKnows(page);
      await openFlow(page, "sample.repos.list");
      await expect(page.getByTestId("published-unknown")).toContainText("git cannot read");
      await page.getByLabel("Title").fill("Changed");
      await page.keyboard.press("ControlOrMeta+s");
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("git cannot read what is published");
      await expect(dialog.getByRole("button", { name: "Save as a new version" })).toBeFocused();
      // Nothing behind it takes a key or the focus.
      await page.keyboard.press("ControlOrMeta+z");
      const focused = page.locator(":focus");
      const round = ["Cancel", "Replace this file", "Save as a new version"];
      for (const name of round) {
        await page.keyboard.press("Tab");
        await expect(focused).toHaveText(name);
      }
      for (const name of ["Replace this file", "Cancel", "Save as a new version"]) {
        await page.keyboard.press("Shift+Tab");
        await expect(focused).toHaveText(name);
      }
      // Cancelled, the focus is where it was, and nothing is lost.
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(page.getByLabel("Title")).toBeFocused();
      await expect(page.getByLabel("Title")).toHaveValue("Changed");
      await page.keyboard.press("ControlOrMeta+s");
      await dialog.getByRole("button", { name: "Save as a new version" }).click();
      await expect(page.getByTestId("flow-version")).toHaveText("v1.0.1");
      // That all went well is no problem: it waits behind the warning, out of the problems list.
      await expect(page.getByTestId("published-unknown")).toBeVisible();
      await expect(page.getByTestId("note")).toHaveCount(0);
      await expect(page.getByLabel("Title")).toHaveValue("Changed");
    });
  });
}
