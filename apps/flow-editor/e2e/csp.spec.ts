import { expect, test } from "@playwright/test";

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

  await page.getByTestId("flow-project.repos.discover").click();
  await expect(page.getByTestId("node-find")).toBeVisible();
  await expect(page.getByTestId("node-record")).toBeVisible();
  await expect(page.getByTestId("node-report")).toBeVisible();
  await expect(page.getByTestId("issue-counts")).toHaveText(/0 errors/);
  // A loosened floor still reports: the action-input checks run too.
  await page.getByTestId("node-find").click();
  const depth = page.getByRole("spinbutton", { name: "max_depth" });
  await depth.fill("9");
  await depth.blur();
  await expect(page.getByRole("button", { name: /Issue loosened-floor/ }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Issue (parse|schema)/ })).toHaveCount(0);

  const violations = await page.evaluate(
    () => (window as unknown as { __violations: string[] }).__violations,
  );
  expect(violations).toEqual([]);
  expect(errors.filter((e) => /Content Security Policy|EvalError|unsafe-eval/i.test(e))).toEqual(
    [],
  );
});
