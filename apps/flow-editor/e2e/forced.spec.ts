import { expect, type Locator, type Page, test } from "@playwright/test";
import { SCENES } from "./scenes.ts";

/**
 * The contrast themes of Windows: the system picks the colours, and takes away fills and shadows.
 * What says something by one of them only must still say it.
 */
const PICKED = [
  ["graph", ".tab.active", "active"],
  ["graph", ".source-button.active", "active"],
  ["graph", ".flow-item.open", "open"],
  ["graph", ".side-tabs .active", "active"],
  ["step-branch", ".step-item.selected", "selected"],
  ["step-branch", ".step.selected", "selected"],
  ["lite-playbook", ".part-item.open", "open"],
  ["run-finished", ".run-steps li.open", "open"],
  ["run-events", ".run-tabs .active", "active"],
  ["run-compared", ".run-compare tr.first", "first"],
  ["run-graph", ".breakpoint.set", "set"],
  ["versions-history", ".v-page.active", "active"],
  ["versions-history", ".v-row.open", "open"],
  ["versions-change-picked", ".ch-pick.on", "on"],
  ["versions-compare-inline", '.td-line[data-sign="+"]', "td-line"],
] as const;

/** What has no words, only a colour or a shape. */
const DRAWN = [
  ["issue-in-the-json", ".sev"],
  ["issue-in-the-json", "[class*=cm-lint-marker-]"],
  ["json-selection", ".cm-selectionBackground"],
  ["undo-and-redo", ".dirty-dot"],
  ["run-list", ".run-dot"],
  ["graph", ".out-handle"],
  ["graph", ".react-flow__edge-path"],
  ["versions-compare-graph", ".v-key line"],
] as const;

test.use({ contextOptions: { forcedColors: "active" } });

async function open(page: Page, name: string) {
  await page.emulateMedia({ forcedColors: "active" });
  await SCENES.find((s) => s.name === name)?.go(page);
  await page.mouse.move(0, (page.viewportSize()?.height ?? 900) - 1);
  expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
}

/** How many points of two pictures are told apart at 3:1. */
async function apart(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async (two) => {
      const [p, q] = await Promise.all(
        two.map(async (text) => {
          const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
          const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
          const canvas = new OffscreenCanvas(picture.width, picture.height);
          const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
          ctx.drawImage(picture, 0, 0);
          return ctx.getImageData(0, 0, picture.width, picture.height).data;
        }),
      );
      if (!p || !q) return 0;
      const light = (d: Uint8ClampedArray, i: number) => {
        const [r, g, b] = [0, 1, 2].map((k) => {
          const v = (d[i + k] ?? 0) / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        }) as [number, number, number];
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let n = 0;
      for (let i = 0; i < Math.min(p.length, q.length); i += 4) {
        const [x, y] = [light(p, i), light(q, i)];
        if ((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) >= 3) n++;
      }
      return n;
    },
    [a.toString("base64"), b.toString("base64")],
  );
}

/** The place of something on the page, with a little around it: a ring is outside it. */
async function placeOf(page: Page, of: Locator) {
  const box = await of.boundingBox();
  if (!box) throw new Error(`${of} is not there`);
  const x = Math.max(0, Math.floor(box.x) - 4);
  const y = Math.max(0, Math.floor(box.y) - 4);
  const size = page.viewportSize() ?? { width: 1440, height: 900 };
  const width = Math.min(Math.ceil(box.width) + 8, size.width - x);
  return { x, y, width, height: Math.min(Math.ceil(box.height) + 8, size.height - y) };
}

/** Takes a picture as it is and one after a change, and says how far they are apart. */
async function change(
  page: Page,
  of: Locator,
  what: (el: Element, name: string) => void,
  arg = "",
) {
  const clip = await placeOf(page, of);
  const before = await page.screenshot({ clip });
  await of.evaluate(what as (el: SVGElement | HTMLElement, name: string) => void, arg);
  return apart(page, before, await page.screenshot({ clip }));
}

test.describe("in the colours of the system, it is still seen", () => {
  for (const scene of new Set(PICKED.map(([s]) => s)))
    test(`what is picked, on ${scene}`, async ({ page }) => {
      await open(page, scene);
      for (const [, which, name] of PICKED.filter(([s]) => s === scene)) {
        const of = page.locator(which).first();
        const n = await change(page, of, (el, c) => el.classList.remove(c), name);
        expect.soft(n, which).toBeGreaterThan(12);
      }
    });

  // These have the system's two colours for it, and so has every word in them.
  for (const scene of ["graph", "step-branch", "lite-playbook", "versions-change-picked"])
    test(`the words of what is picked, also with the pointer on it, on ${scene}`, async ({
      page,
    }) => {
      await open(page, scene);
      const filled = ".tab.active, .sidebar :is(.active, .open, .selected), .ch-pick.on";
      const all = await page.locator(filled).all();
      expect(all.length).toBeGreaterThan(1);
      for (const of of all) {
        const others = () =>
          of.evaluate((el) => {
            const probe = document.createElement("i");
            probe.style.cssText =
              "forced-color-adjust: none; color: HighlightText; background-color: Highlight";
            document.body.append(probe);
            const { color, backgroundColor } = getComputedStyle(probe);
            const want = [color, backgroundColor, "rgba(0, 0, 0, 0)"];
            probe.remove();
            return [el, ...el.querySelectorAll(":not(.dirty-dot)")].flatMap((e) => {
              const s = getComputedStyle(e);
              const right = s.color === want[0] && s.backgroundColor === want[e === el ? 1 : 2];
              return right ? [] : [`${e.className}: ${s.color} on ${s.backgroundColor}`];
            });
          });
        expect(await others()).toEqual([]);
        await of.hover();
        expect(await others()).toEqual([]);
      }
    });

  for (const scene of new Set(DRAWN.map(([s]) => s)))
    test(`what is only drawn, on ${scene}`, async ({ page }) => {
      await open(page, scene);
      for (const [, which] of DRAWN.filter(([s]) => s === scene)) {
        const of = page.locator(which).first();
        const n = await change(page, of, (el) => {
          (el as HTMLElement).style.visibility = "hidden";
        });
        expect.soft(n, which).toBeGreaterThan(6);
      }
    });

  test("whether a box is ticked, and a choice is made", async ({ page }) => {
    await open(page, "graph");
    for (const type of ["checkbox", "radio"])
      for (const off of [false, true]) {
        await page.evaluate(
          ([kind, disabled]) => {
            const el = document.createElement("input");
            Object.assign(el, { type: kind, disabled, checked: true, id: "planted" });
            document.getElementById("planted")?.remove();
            document.querySelector(".inspector")?.prepend(el);
          },
          [type, off] as const,
        );
        const n = await change(page, page.locator("#planted"), (el) => {
          (el as HTMLInputElement).checked = false;
        });
        expect.soft(n, `${type}${off ? ", out of use" : ""}`).toBeGreaterThan(12);
      }
  });
});
