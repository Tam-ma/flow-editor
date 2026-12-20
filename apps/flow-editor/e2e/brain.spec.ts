import { expect, type Page, test } from "@playwright/test";
import { BRAIN, openBuild } from "./brain.ts";
import { documentText, openFlow } from "./flows.ts";
import { closeSettings, openSettings } from "./settings.ts";
import { versionsPage } from "./versions.ts";

const stored = (page: Page, file: string): Promise<string | null> =>
  page.evaluate(
    (p) =>
      (
        window as unknown as { __memoryHost: { files: Map<string, string> } }
      ).__memoryHost.files.get(p) ?? null,
    `${BRAIN}/${file}`,
  );

test("opens a Brain flow, with the schema and catalog of the tamma folder", async ({ page }) => {
  await openBuild(page);
  const settings = await openSettings(page);
  await expect(settings.getByTestId("place")).toHaveText("Brain flows are read from brain.");
  await expect(settings.getByTestId("product-path")).toHaveText("/memory/tamma");
  await expect(settings.getByTestId("own-copies")).toHaveCount(0);
  await closeSettings(page);
  await expect(page.getByTestId("step-list").locator("li")).toHaveCount(13);
  await expect(page.getByTestId("node-Pick")).toBeVisible();
  await expect(page.getByTestId("issue-counts")).toHaveText("0 errors · 0 warnings");
});

test("edits a step, says what a cell would refuse, and saves that line only", async ({ page }) => {
  await openBuild(page);
  const before = (await stored(page, "sample-build/1.1.0.json"))!.split("\n");
  await page.getByTestId("step-item-Begin").click();
  const steps = page.getByLabel("Steps before the run halts", { exact: true });
  await steps.fill("500");
  await expect(page.getByTestId("loosened-maxSteps")).toContainText("100");
  await expect(
    page.getByRole("button", { name: /Problem: Outside the allowed limit/ }),
  ).toBeVisible();
  await steps.fill("50");
  await expect(page.getByTestId("issue-counts")).toHaveText("0 errors · 0 warnings");
  await page.getByTestId("save").click();
  await expect(page.getByTestId("note")).toContainText("Saved sample-build 1.1.0");
  const after = (await stored(page, "sample-build/1.1.0.json"))!.split("\n");
  expect(after.filter((l, i) => l !== before[i])).toEqual(['            "value": 50']);
});

test("takes an input from a variable, and leads an outcome to another step", async ({ page }) => {
  await openBuild(page);
  await page.getByTestId("tab-split").click();
  await page.getByTestId("step-item-Record").click();
  await page
    .getByTestId("inspector")
    .getByLabel("Result", { exact: true })
    .selectOption("answerVariable");
  await page.getByTestId("step-item-RunTask").click();
  await page.getByLabel("on Expired").selectOption("Summarise");
  const root = JSON.parse(await documentText(page)).root;
  const record = root.activities.find((a: { id: string }) => a.id === "Record");
  expect(record.resultJson.expression.value.id).toBe("answerVariable");
  const ways = root.connections
    .filter((c: { source: { activity: string } }) => c.source.activity === "RunTask")
    .map((c: { source: { port: string }; target: { activity: string } }) => [
      c.source.port,
      c.target.activity,
    ]);
  expect(ways).toContainEqual(["Expired", "Summarise"]);
  // What was edited is still what Brain's checks take.
  await expect(page.getByTestId("issue-counts")).toContainText("0 errors");
});

test("makes a new version that breaks its caller, and updates the caller", async ({ page }) => {
  await openBuild(page);
  await openFlow(page, "sample-check");
  await expect(page.getByTestId("published-note")).toBeVisible();
  await page.getByTestId("new-version").click();
  await expect(page.getByTestId("flow-version")).toHaveText("v1.0.1");
  await page.getByTestId("step-item-Same").click();
  await page.getByRole("button", { name: "Remove step" }).click();
  await page.getByTestId("save").click();
  await page.getByRole("button", { name: "Raise it to 2.0.0 and save" }).click();
  await expect(page.getByTestId("note")).toContainText("Saved sample-check 2.0.0");
  expect(JSON.parse((await stored(page, "sample-check/2.0.0.json"))!).version).toBe(2);
  await versionsPage(page, "callers");
  const caller = page.getByTestId("caller-brain-sample-build");
  await expect(caller).toContainText("Left behind");
  await caller.getByRole("button", { name: /New version with/ }).click();
  await expect(page.getByTestId("flow-id")).toHaveText("sample-build");
  await page.getByTestId("save").click();
  await expect(page.getByTestId("note")).toContainText("Saved sample-build 1.2.0");
  const saved = JSON.parse((await stored(page, "sample-build/1.2.0.json"))!);
  expect(saved.requires.flows).toEqual({ "sample-check": "^2.0.0" });
});
