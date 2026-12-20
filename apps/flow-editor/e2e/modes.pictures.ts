import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "@playwright/test";
import { NOT_PICTURED, SCENES } from "./scenes.ts";

/**
 * A picture of every scene in both modes, at the size the window opens at
 * (`pnpm screenshots modes`), and the list of what they show.
 */
const OUT = fileURLToPath(new URL("../../../docs/screenshots/", import.meta.url));
const SIZE = { width: 1440, height: 900 };

for (const mode of ["light", "dark"] as const) {
  test.describe(mode, () => {
    test.use({ viewport: SIZE, colorScheme: mode });

    test("the list", () => {
      const lines = SCENES.map((s) => `- [${s.name}.png](${s.name}.png): ${s.says}`);
      writeFileSync(
        `${OUT}${mode}-mode/README.md`,
        `# The ${mode} mode\n\nEvery screen, dialog and state at ${SIZE.width}×${SIZE.height}, with made-up flows. Runs are simulated, and say so. Written by \`modes.pictures.ts\`.\n\n${lines.join("\n")}\n\nNot pictured:\n\n${NOT_PICTURED.map((t) => `- ${t}`).join("\n")}\n`,
      );
    });

    for (const scene of SCENES) {
      test(scene.name, async ({ page }) => {
        await scene.go(page);
        if (!scene.still) await page.mouse.move(0, SIZE.height - 1);
        await page.waitForTimeout(400);
        await page.screenshot({ path: `${OUT}${mode}-mode/${scene.name}.png` });
      });
    }
  });
}
