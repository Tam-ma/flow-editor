import { expect, type Page, test } from "@playwright/test";

const CONDITION = "steps.find.output.count > 0";

async function openSplit(page: Page, id = "project.review.sample") {
  await page.goto("/");
  await page.getByTestId("engine").selectOption("2");
  await page.getByTestId(`flow-${id}`).click();
  await expect(page.getByTestId("flow-id")).toHaveText(id);
  await page.getByTestId("tab-split").click();
  await expect(page.getByTestId("node-find")).toBeVisible();
}

/** What the graph shows, measured on screen. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const box = (e: Element) => {
      const r = e.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const all = (q: string) => [...document.querySelectorAll<HTMLElement>(q)];
    const named = (e: HTMLElement) => ({
      name: e.dataset.testid ?? e.textContent ?? "",
      ...box(e),
    });
    const px = (e: HTMLElement) =>
      (Number.parseFloat(getComputedStyle(e).fontSize) * e.getBoundingClientRect().height) /
      e.offsetHeight;
    return {
      pane: box(document.querySelector("[data-testid=graph]")!),
      controls: box(document.querySelector("[data-testid=zoom-controls]")!),
      nodes: all("[data-testid=graph] [data-testid^=node-]").map(named),
      labels: all(".port-label, .route-label").map((e) => ({ ...named(e), px: px(e) })),
      titles: all(".step-id").map(px),
      zoom: document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform,
    };
  });
}

type Measured = Awaited<ReturnType<typeof measure>>;
type Box = Measured["pane"];
const meet = (a: Box, b: Box) =>
  a.left < b.right - 0.5 &&
  b.left < a.right - 0.5 &&
  a.top < b.bottom - 0.5 &&
  b.top < a.bottom - 0.5;

function expectWhole(m: Measured) {
  expect(m.nodes).toHaveLength(11);
  for (const n of m.nodes) {
    expect(n.left, `${n.name} left`).toBeGreaterThanOrEqual(m.pane.left);
    expect(n.top, `${n.name} top`).toBeGreaterThanOrEqual(m.pane.top);
    expect(n.right, `${n.name} right`).toBeLessThanOrEqual(m.pane.right);
    expect(n.bottom, `${n.name} bottom`).toBeLessThanOrEqual(m.pane.bottom);
    expect(meet(n, m.controls), `${n.name} under the controls`).toBe(false);
  }
}

/** The measurements once the graph has settled in its pane. */
async function settled(page: Page): Promise<Measured> {
  let last = "";
  await expect
    .poll(async () => {
      const now = JSON.stringify(await measure(page));
      const same = now === last;
      last = now;
      return same;
    })
    .toBe(true);
  return JSON.parse(last);
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test.describe(`split view at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test("opens with the whole flow in the pane, clear of the controls", async ({ page }) => {
      await openSplit(page);
      expectWhole(await settled(page));
    });

    test("keeps its text readable, and no label on another", async ({ page }) => {
      await openSplit(page);
      const m = await settled(page);
      for (const t of m.titles) expect(t).toBeGreaterThanOrEqual(10.9);
      for (const l of m.labels) expect(l.px, l.name).toBeGreaterThanOrEqual(9.4);
      for (const [i, a] of m.labels.entries()) {
        for (const b of m.labels.slice(i + 1)) {
          expect(meet(a, b), `${a.name} on ${b.name}`).toBe(false);
        }
      }
    });

    test("fits again when a panel closes, unless the person moved the graph", async ({ page }) => {
      await openSplit(page);
      const before = await settled(page);
      await page.getByRole("button", { name: "Hide the inspector" }).click();
      await page.keyboard.press("ControlOrMeta+b");
      await expect(page.getByTestId("sidebar")).toBeHidden();
      const wide = await settled(page);
      expectWhole(wide);
      expect(wide.zoom).not.toBe(before.zoom);

      await page.getByRole("button", { name: "Zoom in" }).click();
      const zoomed = await settled(page);
      expect(zoomed.zoom).not.toBe(wide.zoom);
      await page.keyboard.press("ControlOrMeta+b");
      await expect(page.getByTestId("sidebar")).toBeVisible();
      expect((await settled(page)).zoom).toBe(zoomed.zoom);

      await page.getByRole("button", { name: "Fit view" }).click();
      expectWhole(await settled(page));
    });
  });
}

test("a panned graph stays where it was put when the pane changes", async ({ page }) => {
  await openSplit(page);
  await settled(page);
  const pane = (await page.locator(".react-flow__pane").boundingBox())!;
  await page.mouse.move(pane.x + 6, pane.y + pane.height - 6);
  await page.mouse.down();
  await page.mouse.move(pane.x + 46, pane.y + pane.height - 36, { steps: 4 });
  await page.mouse.up();
  const panned = await settled(page);
  await page.getByRole("button", { name: "Hide the inspector" }).click();
  expect((await settled(page)).zoom).toBe(panned.zoom);
});

test("a long condition is whole on hover, on keyboard focus and in the inspector", async ({
  page,
}) => {
  await openSplit(page);
  await settled(page);
  const tip = page.getByRole("tooltip");
  await expect(tip).toHaveCount(0);
  await page.locator('[data-testid="node-any"] [data-handleid="case:0"]').hover();
  await expect(tip).toContainText(CONDITION);
  await page.mouse.move(2, 2);
  await expect(tip).toHaveCount(0);

  const port = page.getByRole("button", { name: `any: ${CONDITION}` });
  await port.focus();
  await expect(tip).toContainText(CONDITION);
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);

  await port.press("Enter");
  const when = page.getByLabel("case 1 when");
  await expect(when).toHaveValue(CONDITION);
  const cut = await when.evaluate(
    (e) => e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight,
  );
  expect(cut).toBe(false);
});
