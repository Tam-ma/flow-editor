import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { changeFolder, closeSettings, openSettings, ownCopies } from "./settings.ts";

const contract = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../../packages/source-desktop/contract/${name}`, import.meta.url)),
    "utf8",
  );

// The preview server sends the CSP from tauri.conf.json (see vite.config.ts), so this is the
// production build under the policy the packaged app enforces.
test("the production build works under the app's CSP", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.headers()["content-security-policy"]).toContain("default-src 'self'");
  expect(response?.headers()["content-security-policy"]).not.toContain("unsafe-eval");
  await page.evaluate(() => {
    (window as unknown as { __violations: string[] }).__violations = [];
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { __violations: string[] }).__violations.push(
        `${e.violatedDirective} ${e.blockedURI}`,
      ),
    );
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });

  await page.getByTestId("flow-sample.repos.list").click();
  await expect(page.getByTestId("node-scan")).toBeVisible();
  await expect(page.getByTestId("node-note")).toBeVisible();
  await expect(page.getByTestId("node-share")).toBeVisible();
  await expect(page.getByTestId("issue-counts")).toHaveText(/0 errors/);
  // A loosened floor still reports: the action-input checks run too.
  await page.getByTestId("node-scan").click();
  const depth = page.getByRole("textbox", { name: "Max depth" });
  await depth.fill("9");
  await depth.blur();
  await expect(
    page.getByRole("button", { name: /Problem: Outside the allowed limit/ }).first(),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: /Problem: (The JSON cannot be read|A field is missing or wrong)/,
    }),
  ).toHaveCount(0);

  const violations = await page.evaluate(
    () => (window as unknown as { __violations: string[] }).__violations,
  );
  expect(violations).toEqual([]);
  expect(errors.filter((e) => /Content Security Policy|EvalError|unsafe-eval/i.test(e))).toEqual(
    [],
  );
});

// A schema the build has never seen is checked under the CSP: nothing is compiled.
test("checks flows against the schema and catalog of the folder", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  const schema = JSON.parse(contract("shared-flow.schema.v1.json"));
  schema.required.push("owner");
  const catalog = JSON.parse(contract("action-catalog.stub.json"));
  catalog.definitionFormat = 2;
  catalog.engine.current = 2;

  await page.goto("/");
  await page.getByTestId("flow-sample.repos.list").click();
  await expect(ownCopies(page)).resolves.toContain("flow-catalog.v1.json");
  /** Puts files in another checkout, next to a copy of the flow, and switches to it. */
  const switchTo = async (root: string, files: Record<string, string>) => {
    await page.evaluate(
      ([to, put]) => {
        const host = (
          window as unknown as {
            __memoryHost: { files: Map<string, string>; next: { folder?: string } };
          }
        ).__memoryHost;
        const flows = "crates/tamma-workflows/flows";
        const flow = "sample.repos.list/1.0.0.json";
        host.files.set(
          `${to}/${flows}/${flow}`,
          host.files.get(`/memory/tamma-desktop/${flows}/${flow}`) ?? "",
        );
        for (const [name, text] of Object.entries(put)) {
          host.files.set(`${to}/${flows}/${name}`, text);
        }
        host.next.folder = to;
      },
      [root, files] as const,
    );
    await changeFolder(page, "product");
    await expect(page.getByTestId("flow-sample.repos.list")).toBeVisible();
    await expect((await openSettings(page)).getByTestId("product-path")).toHaveText(root);
    await closeSettings(page);
    await page.getByTestId("flow-sample.repos.list").click();
    await expect(page.getByTestId("node-scan")).toBeVisible();
  };

  await switchTo("/memory/published", {
    "shared-flow.schema.json": JSON.stringify(schema),
    "flow-catalog.v1.json": JSON.stringify(catalog),
  });
  await expect(page.getByText("Owner is missing")).toBeVisible();
  await expect((await openSettings(page)).getByTestId("engine")).toHaveValue("2");
  await closeSettings(page);
  // The flow open is of format 1: no copy of the editor's own is used for it.
  await expect(ownCopies(page)).resolves.toBe("");

  await switchTo("/memory/broken", { "flow-catalog.v1.json": '{ "actions": [' });
  // Said once, in the problems, with Read again; the flow's own row of it is left out.
  const said = page.getByTestId("issues").getByTestId("contract-error");
  await expect(said).toContainText("Can't read flow-catalog.v1.json: line 1, column");
  await expect(said.getByRole("button", { name: "Read again" })).toBeVisible();
  await expect(page.locator(".banner.message")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /Problem: The rules could not be read/ }),
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});
