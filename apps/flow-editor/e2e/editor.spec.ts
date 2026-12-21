import { expect, type Page, test } from "@playwright/test";
import { closeSettings, openSettings, pickSetting } from "./settings.ts";

const FLOWS = "/memory/tamma-desktop/crates/tamma-workflows/flows";
const LISTING = `${FLOWS}/sample.repos.list/1.0.0.json`;

/** The JSON view's text, as CodeMirror holds it. */
async function jsonText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const lines = [...document.querySelectorAll(".cm-content .cm-line")];
    return lines.map((l) => l.textContent ?? "").join("\n");
  });
}

/** A file as the in-memory host holds it. */
async function stored(page: Page, path: string): Promise<string | undefined> {
  return page.evaluate(
    (p) =>
      (
        window as unknown as { __memoryHost: { files: Map<string, string> } }
      ).__memoryHost.files.get(p),
    path,
  );
}

async function openFlow(page: Page, id: string) {
  await page.goto("/");
  await page.getByTestId(`flow-${id}`).click();
  await expect(page.getByTestId("flow-id")).toHaveText(id);
}

const stepOrder = (page: Page) =>
  page
    .getByTestId("step-list")
    .locator("li")
    .evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")?.replace("step-item-", "")));

test("shows the three sources, each of which can be opened", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Desktop/ })).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Lite/ })).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Brain/ })).toBeEnabled();
  // Which of the editor's own copies is used shows only in the settings, and only for what is open.
  await expect(page.getByText(/stub|contract/i)).toHaveCount(0);
  const settings = await openSettings(page);
  await expect(settings.getByTestId("own-copies")).toHaveCount(0);
  await expect(settings.getByTestId("product-path")).toHaveText("/memory/tamma-desktop");
  await expect(settings.getByTestId("flows-path")).toHaveText("/memory/flows");
  // The flows folder has none of Desktop's yet.
  await expect(settings.getByTestId("place")).toContainText("read from the Desktop folder itself");
  await closeSettings(page);
});

test("checks against the engine chosen, and the palette follows it", async ({ page }) => {
  await openFlow(page, "sample.review");
  await expect((await openSettings(page)).getByTestId("engine")).toHaveValue("1");
  await closeSettings(page);
  await expect(page.getByRole("button", { name: /Problem: Needs a newer engine/ })).toBeVisible();
  await page.getByTestId("add-step").click();
  await expect(page.getByTestId("action-step:repos.find")).toBeVisible();
  await expect(page.getByTestId("add-branch")).toHaveCount(0);
  await page.getByTestId("add-step").click();
  await pickSetting(page, "engine", "2");
  await expect(page.getByTestId("issue-counts")).toHaveText("0 errors · 0 warnings");
  await page.getByTestId("add-step").click();
  await expect(page.getByTestId("add-branch")).toBeVisible();
  await expect(page.getByTestId("add-parallel")).toHaveCount(0);
});

test("filters the flow list", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("flow-list").locator("li")).toHaveCount(2);
  await page.getByLabel("Filter flows").fill("review");
  await expect(page.getByTestId("flow-list").locator("li")).toHaveCount(1);
  await expect(page.getByTestId("flow-sample.review")).toBeVisible();
});

test("opens a flow as a graph", async ({ page }) => {
  await openFlow(page, "sample.repos.list");
  await expect(page.getByTestId("flow-title")).toHaveText("List the sample repositories");
  await expect(page.getByTestId("flow-version")).toHaveText("v1.0.0");
  for (const id of ["scan", "note", "share"]) {
    await expect(page.getByTestId(`node-${id}`)).toBeVisible();
  }
  await expect(page.getByTestId("node-end")).toBeVisible();
  await expect(page.getByTestId("issue-counts")).toHaveText("0 errors · 0 warnings");
});

test("edits a parameter in the inspector and the JSON follows", async ({ page }) => {
  await openFlow(page, "sample.repos.list");
  await page.getByTestId("node-scan").click();
  await expect(page.getByLabel("Id", { exact: true })).toHaveValue("scan");
  await page.getByLabel("Max depth").fill("4");
  await page.getByTestId("tab-json").click();
  await expect.poll(() => jsonText(page)).toContain('"max_depth": 4,');
});

test("loosening a floor shows at the field, on the step and in the issues", async ({ page }) => {
  await openFlow(page, "sample.repos.list");
  await page.getByTestId("node-scan").click();
  await page.getByLabel("Max depth").fill("9");
  await expect(page.getByTestId("loosened-max_depth")).toContainText(
    "The most the app allows is 6.",
  );
  await expect(page.getByTestId("flag-scan")).toBeVisible();
  const issue = page.getByRole("button", { name: /Problem: Outside the allowed limit/ });
  await expect(issue).toBeVisible();
  await page.getByTestId("tab-graph").click();
  await page.getByText("List the sample repositories").first().click(); // anywhere neutral
  await issue.click();
  // Picking it shows the JSON (split) with a lint marker at the line.
  await expect(page.getByTestId("tab-split")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cm-lintRange-error").first()).toBeVisible();
  await expect(page.locator(".cm-activeLine")).toContainText('"max_depth": 9');
  await expect(page.getByLabel("Id", { exact: true })).toHaveValue("scan");
});

test("adds, removes and reorders steps", async ({ page }) => {
  await openFlow(page, "sample.repos.list");
  await page.getByTestId("node-scan").click();
  await page.getByTestId("add-step").click();
  await expect(page.getByTestId("add-branch")).toHaveCount(0); // not on engine 1
  await page.getByTestId("action-step:repos.find").click();
  await expect(page.getByTestId("node-action_1")).toBeVisible();
  expect(await stepOrder(page)).toEqual(["scan", "action_1", "note", "share"]);

  await page.getByRole("button", { name: "Move down" }).click();
  expect(await stepOrder(page)).toEqual(["scan", "note", "action_1", "share"]);

  await page.getByTestId("step-item-share").dragTo(page.getByTestId("step-item-scan"));
  expect(await stepOrder(page)).toEqual(["share", "scan", "note", "action_1"]);

  await page.getByTestId("step-item-action_1").click();
  await page.getByRole("button", { name: "Remove step" }).click();
  await expect(page.getByTestId("node-action_1")).toHaveCount(0);
  expect(await stepOrder(page)).toEqual(["share", "scan", "note"]);
});

test("undo and redo cover every edit", async ({ page }) => {
  await openFlow(page, "sample.repos.list");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await expect(save).toBeDisabled();
  await page.getByTestId("node-note").click();
  await page.getByTestId("add-step").click();
  await page.getByTestId("action-step:repos.find").click();
  await expect(page.getByTestId("node-action_1")).toBeVisible();
  await page.getByTestId("node-scan").click();
  await page.getByLabel("Max depth").fill("5");
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("node-action_1")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  // Back where it started: nothing to save.
  await expect(save).toBeDisabled();
  await page.getByRole("button", { name: "Redo" }).click();
  await expect(page.getByTestId("node-action_1")).toBeVisible();
  await expect(save).toBeEnabled();
  // The keyboard works too.
  await page.locator(".react-flow__pane").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByTestId("node-action_1")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(page.getByTestId("node-action_1")).toBeVisible();
});

test("editing the JSON changes the graph, and broken JSON keeps the last graph", async ({
  page,
}) => {
  await openFlow(page, "sample.repos.list");
  await page.getByTestId("tab-split").click();
  const line = page.locator(".cm-line", { hasText: '"stage_id": "note"' });
  // CodeMirror renders only the lines near the view: scroll down until the line is there.
  for (let i = 0; i < 40 && (await line.count()) === 0; i++) {
    await page.locator(".cm-scroller").evaluate((el) => el.scrollBy(0, 300));
    await page.waitForTimeout(50);
  }
  await line.scrollIntoViewIfNeeded();
  await line.click();
  // The cursor in the JSON selects the step it is in.
  await expect(page.getByLabel("Id", { exact: true })).toHaveValue("note");
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await page.keyboard.type('2"');
  // Mid-edit the text does not parse: the graph keeps the last good state and the error shows.
  await expect(page.getByTestId("stale")).toBeVisible();
  await expect(page.getByTestId("node-note")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Problem: The JSON cannot be read/ }),
  ).toBeVisible();
  // The last good version is read-only until the JSON parses again.
  await expect(page.getByTestId("stale-banner")).toBeVisible();
  await expect(page.getByTestId("add-step")).toBeDisabled();
  await expect(page.getByLabel("Id", { exact: true })).toBeDisabled();
  await page.keyboard.type(",");
  await expect(page.getByTestId("stale")).toHaveCount(0);
  await expect(page.getByTestId("node-note2")).toBeVisible();
  await expect(page.getByTestId("node-note")).toHaveCount(0);
});

test("dragging from a route slot to a step connects them", async ({ page }) => {
  await openFlow(page, "sample.repos.list");
  const from = page.locator('[data-testid="node-scan"] [data-handleid="on:failed"]');
  const to = page.getByTestId("node-share");
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error("no boxes");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + 20, { steps: 12 });
  await page.mouse.up();
  await page.getByTestId("tab-json").click();
  await expect.poll(() => jsonText(page)).toContain('"failed": "share"');
  await expect.poll(() => jsonText(page)).toContain('"format": 2');
});

test("saves to the checkout, keeping a CRLF file CRLF", async ({ page }) => {
  await page.goto("/");
  await page.evaluate((p) => {
    const h = (window as unknown as { __memoryHost: { files: Map<string, string> } }).__memoryHost;
    h.files.set(p, (h.files.get(p) ?? "").replaceAll("\n", "\r\n"));
  }, LISTING);
  await page.getByTestId("flow-sample.repos.list").click();
  await page.getByTestId("node-scan").click();
  await page.getByLabel("Max depth").fill("2");
  await expect(page.locator(".tag.dirty")).toHaveText("unsaved");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("note")).toContainText("Saved sample.repos.list 1.0.0");
  const text = (await stored(page, LISTING)) ?? "";
  expect(text).toContain('"max_depth": 2,\r\n');
  expect(text.replaceAll("\r\n", "")).not.toContain("\n");
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
});

test("duplicates a flow under a new id at version 1.0.0", async ({ page }) => {
  await openFlow(page, "sample.review");
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByRole("button", { name: "Duplicate…" }).click();
  await page.getByLabel("New flow id").fill("sample.copy");
  await page.getByRole("button", { name: "Duplicate", exact: true }).click();
  await expect(page.getByTestId("flow-id")).toHaveText("sample.copy");
  await expect(page.getByTestId("flow-version")).toHaveText("v1.0.0");
  await expect(page.getByTestId("flow-sample.copy")).toContainText("new");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect(await stored(page, `${FLOWS}/sample.copy/1.0.0.json`)).toContain('"id": "sample.copy"');
});

test("imports and exports a definition", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const h = (
      window as unknown as {
        __memoryHost: { next: { importFile?: { name: string; text: string } } };
      }
    ).__memoryHost;
    h.next.importFile = {
      name: "x.json",
      text: JSON.stringify(
        {
          id: "project.imported",
          version: "1.0.0",
          title: "Imported",
          description: "An imported flow.",
          triggers: { "person-request": {} },
          stages: [{ kind: "action", stage_id: "share", action: "repos.report", params: {} }],
        },
        null,
        2,
      ),
    };
  });
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByRole("button", { name: "Import…" }).click();
  await expect(page.getByTestId("flow-id")).toHaveText("project.imported");
  await expect(page.getByTestId("node-share")).toBeVisible();
  await page.getByRole("button", { name: "File", exact: true }).click();
  await page.getByRole("button", { name: "Export…" }).click();
  await expect(page.getByTestId("note")).toContainText("/exports/project.imported-1.0.0.json");
});

test("broken JSON can be discarded for the last version that parsed", async ({ page }) => {
  await openFlow(page, "sample.repos.list");
  await page.getByTestId("tab-json").click();
  await page.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("oops");
  await expect(page.getByTestId("stale")).toBeVisible();
  await page.getByRole("button", { name: /Discard the text/ }).click();
  await expect(page.getByTestId("stale")).toHaveCount(0);
  await expect(page.getByTestId("add-step")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
});

test("what the keyboard goes to is in view with its whole ring, in every list that scrolls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  await openFlow(page, "sample.review");
  /** How far the ring of what has the focus is from each edge of what scrolls it; < 0 is cut. */
  const room = () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const ring = Number.parseFloat(getComputedStyle(el).outlineWidth);
      const at = el.getBoundingClientRect();
      let least = Number.POSITIVE_INFINITY;
      for (let up = el.parentElement; up; up = up.parentElement) {
        const s = getComputedStyle(up);
        if (!/auto|scroll/.test(s.overflowY) || up.scrollHeight <= up.clientHeight) continue;
        const box = up.getBoundingClientRect();
        const top = box.top + up.clientTop;
        least = Math.min(least, at.top - ring - top, top + up.clientHeight - at.bottom - ring);
      }
      const said = el.id || el.getAttribute("aria-label") || el.textContent?.slice(0, 30);
      return { name: `${el.tagName} ${said}`, least };
    });
  const seen = new Set<string>();
  // Through the sidebar, the graph and the whole inspector, as a person would go.
  await page.getByTestId("flow-sample.review").focus();
  for (let i = 0; i < 160; i++) {
    await page.keyboard.press("Tab");
    const { name, least } = await room();
    seen.add(name);
    expect(least, name).toBeGreaterThanOrEqual(0);
  }
  expect(seen.size).toBeGreaterThan(70);
});
