import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "@playwright/test";
import { NOT_PICTURED, SCENES } from "./scenes.ts";

/**
 * A picture of every scene in both modes, at the size the window opens at
 * (`pnpm screenshots modes`), and the list of what they show.
 */
const OUT = fileURLToPath(new URL("../../../docs/screenshots/", import.meta.url));
const SIZE = { width: 1440, height: 900 };

const inFolder = (folder?: string) => SCENES.filter((s) => s.folder === folder);
const listOf = (scenes: typeof SCENES) =>
  scenes.map((s) => `- [${s.name}.png](${s.name}.png): ${s.says}`).join("\n");

for (const mode of ["light", "dark"] as const) {
  test.describe(mode, () => {
    test.use({ viewport: SIZE, colorScheme: mode });

    test("the list", () => {
      writeFileSync(
        `${OUT}${mode}-mode/README.md`,
        `# The ${mode} mode\n\nEvery screen, dialog and state at ${SIZE.width}×${SIZE.height}, with made-up flows. Runs are simulated, and say so. Written by \`modes.pictures.ts\`.\n\n${listOf(inFolder())}\n\nNot pictured:\n\n${NOT_PICTURED.map((t) => `- ${t}`).join("\n")}\n`,
      );
    });

    test("the list of the actions", () => {
      mkdirSync(`${OUT}actions-view/${mode}-mode`, { recursive: true });
      writeFileSync(
        `${OUT}actions-view/${mode}-mode/README.md`,
        `# The actions of a source, in the ${mode} mode\n\nThe whole window at ${SIZE.width}×${SIZE.height}. Desktop's actions, Brain's activities and every flow are made up; Lite's are the editor's own copy of its public catalog. Written by \`modes.pictures.ts\`.\n\n${listOf(inFolder("actions-view"))}\n`,
      );
    });

    test("the list of Lite's runs", () => {
      mkdirSync(`${OUT}lite-runner/${mode}-mode`, { recursive: true });
      writeFileSync(
        `${OUT}lite-runner/${mode}-mode/README.md`,
        `# Lite's test runs, in the ${mode} mode\n\nThe whole window at ${SIZE.width}×${SIZE.height}, with the made-up pack. Every run is played from what Lite's real runner wrote for it. Written by \`modes.pictures.ts\`.\n\n${listOf(inFolder("lite-runner"))}\n`,
      );
    });

    for (const scene of SCENES) {
      test(scene.name, async ({ page }) => {
        await scene.go(page);
        if (!scene.still) await page.mouse.move(0, SIZE.height - 1);
        await page.waitForTimeout(400);
        await page.screenshot({
          path: `${OUT}${scene.folder ? `${scene.folder}/` : ""}${mode}-mode/${scene.name}.png`,
        });
      });
    }
  });
}
