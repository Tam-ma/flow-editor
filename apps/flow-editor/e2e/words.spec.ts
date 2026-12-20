import { expect, test } from "@playwright/test";
import { SCENES } from "./scenes.ts";

/**
 * Words of the people who make the editor, not of the ones who use it. A name a person must type
 * or match (a file, a field of the JSON, a code under Details) is shown as code, and not read here.
 */
const JARGON = /\b(checkouts?|stub(bed|s)?|contract|catalogs?|semver|origin\/main|assumed)\b/i;

/** A time in milliseconds, or the name a file gives a time or a limit. */
const RAW = /\b\d[\d,.]*\s?ms\b|\b\w+_(ms|ttl|ttl_ms)\b|\b[a-z]+(Ms|Seconds)\b|\bmax_\w+/;

/**
 * What is shown as code (names to match, the JSON itself, what a tool said), and what a product's
 * own files say, such as the note of a limit in its catalog.
 */
const CODE =
  "code, pre, .mono, .raw-name, .cm-editor, textarea, [data-testid=issue-details], .ceiling";

test.describe("every screen speaks plainly", () => {
  for (const scene of SCENES) {
    test(scene.name, async ({ page }) => {
      await scene.go(page);
      const words = await page.evaluate((code) => {
        const shown: string[] = [];
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const el = n.parentElement;
          if (!el || el.closest(code) || !el.checkVisibility()) continue;
          if (n.textContent?.trim()) shown.push(n.textContent.trim());
        }
        for (const el of document.querySelectorAll<HTMLElement>(
          "[title], [aria-label], [placeholder]",
        )) {
          if (el.closest(code) || !el.checkVisibility()) continue;
          for (const a of ["title", "aria-label", "placeholder"]) {
            const v = el.getAttribute(a);
            if (v) shown.push(v);
          }
        }
        return shown.join("\n");
      }, CODE);
      const lines = words.split("\n").filter((line) => JARGON.test(line));
      expect(lines).toEqual([]);
      // A problem names a field as the field does, and a time in its unit: the file's own name
      // and number are under Details.
      const problems = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".issue .msg")]
          .filter((m) => m.checkVisibility())
          .map((m) => {
            const copy = m.cloneNode(true) as HTMLElement;
            copy.querySelector("[data-testid=issue-details]")?.remove();
            return copy.textContent ?? "";
          }),
      );
      expect(problems.filter((p) => RAW.test(p))).toEqual([]);
    });
  }
});
