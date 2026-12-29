import { expect, type Locator, type Page, test } from "@playwright/test";
import { crowded, long, openFlow, seed, stages, wideLetters, wordy } from "./flows.ts";
import { pickSetting } from "./settings.ts";

const CONDITION = "steps.scan.output.count > 0";

async function openSplit(page: Page, id = "sample.review") {
  await page.goto("/");
  await pickSetting(page, "engine", "2");
  await page.getByTestId(`flow-${id}`).click();
  await expect(page.getByTestId("flow-id")).toHaveText(id);
  await page.getByTestId("tab-split").click();
  await expect(page.getByTestId("node-scan")).toBeVisible();
}

/** The sample playbook of nine steps, in the split view. */
async function openPlaybook(page: Page) {
  await page.goto("/");
  await page.getByTestId("source-lite").click();
  await page.getByTestId("part-paper-plane").click();
  await page.getByTestId("tab-split").click();
  await expect(page.getByTestId("node-measure")).toBeVisible();
}

/** The outcomes named at the end of the sample playbook, apart from the main path's own. */
const outcomesAtEnd = (page: Page) =>
  page.locator('.route-label[aria-label*=" to the end: "]').evaluateAll((all) =>
    all
      .map((e) => e.getAttribute("aria-label")!)
      .filter((l) => !l.startsWith("show to"))
      .map((l) => l.split(": ")[1])
      .sort(),
  );

const zoomOf = async (page: Page) =>
  Number.parseInt((await page.getByTestId("zoom-level").textContent()) ?? "", 10);

/** What the graph shows, measured on screen. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const box = (e: Element) => {
      const r = e.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    };
    const all = (q: string) => [...document.querySelectorAll<HTMLElement>(q)];
    /** The words themselves, not the box they are in. */
    const words = (e: HTMLElement) => {
      const r = document.createRange();
      r.selectNodeContents(e);
      const w = r.getBoundingClientRect();
      const c = e.getBoundingClientRect();
      return {
        left: Math.max(w.left, c.left),
        top: w.top,
        right: Math.min(w.right, c.right),
        bottom: w.bottom,
      };
    };
    const px = (e: HTMLElement) =>
      (Number.parseFloat(getComputedStyle(e).fontSize) * e.getBoundingClientRect().height) /
      e.offsetHeight;
    const text = (e: HTMLElement) => ({
      name: e.textContent ?? "",
      step: e.closest<HTMLElement>("[data-testid^=node-]")?.dataset.testid ?? "",
      tab: e.tabIndex,
      cut: e.scrollWidth > e.clientWidth + 1 || /…$/.test(e.textContent ?? ""),
      px: px(e),
      ...box(e),
    });
    return {
      pane: box(document.querySelector("[data-testid=graph]")!),
      controls: box(document.querySelector("[data-testid=zoom-controls]")!),
      nodes: all("[data-testid=graph] [data-testid^=node-]").map((e) => ({
        name: e.dataset.testid ?? "",
        ...box(e),
      })),
      labels: all(".port-label, .route-label").map(text),
      spill: all(".port-label, .route-label")
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => e.textContent),
      titles: all(".step-id")
        .filter((e) => e.textContent)
        .map((e) => ({ ...text(e), ...words(e) })),
      subs: all(".step-sub").map((e) => ({ ...text(e), ...words(e) })),
      view: document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform,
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

function expectWhole(m: Measured, count = 10) {
  expect(m.nodes).toHaveLength(count);
  for (const n of m.nodes) {
    expect(n.left, `${n.name} left`).toBeGreaterThanOrEqual(m.pane.left);
    expect(n.top, `${n.name} top`).toBeGreaterThanOrEqual(m.pane.top);
    expect(n.right, `${n.name} right`).toBeLessThanOrEqual(m.pane.right);
    expect(n.bottom, `${n.name} bottom`).toBeLessThanOrEqual(m.pane.bottom);
    expect(meet(n, m.controls), `${n.name} under the controls`).toBe(false);
  }
}

/** Every word is readable, on one step or route only, and cut words are stops for the keyboard. */
function expectClear(m: Measured) {
  const wrong: string[] = m.spill.map((t) => `${t} is wider than its label`);
  const steps = new Map(m.nodes.map((n) => [n.name, n]));
  for (const t of m.titles) {
    const n = steps.get(t.step)!;
    if (t.px < 10.9) wrong.push(`${t.name} is ${t.px} px`);
    if (t.top < n.top - 0.5 || t.bottom > n.bottom + 0.5) wrong.push(`${t.name} leaves its step`);
  }
  for (const [i, a] of m.labels.entries()) {
    if (a.px < 9.4) wrong.push(`${a.name} is ${a.px} px`);
    if (a.tab !== (a.cut ? 0 : -1)) wrong.push(`${a.name} has tab index ${a.tab}`);
    for (const b of [...m.labels.slice(i + 1), ...m.titles, ...m.subs]) {
      if (meet(a, b)) wrong.push(`${a.name} is on ${b.name}`);
    }
  }
  // One check for all: there are thousands of pairs.
  expect(wrong).toEqual([]);
}

/** Drags from a port of `pick` to the top of a step. */
async function drag(page: Page, handle: string, to: string) {
  const a = await page
    .locator(`[data-testid="node-pick"] [data-handleid="${handle}"]`)
    .boundingBox();
  const b = await page.locator(`[data-testid="node-${to}"] .in-handle`).boundingBox();
  if (!a || !b) throw new Error("no boxes");
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}

/** Puts the focus on an element as the Tab key does. */
async function tabTo(page: Page, to: Locator) {
  await to.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(to).toBeFocused();
}

/** The measurements once the graph has settled in its pane. */
async function settled(page: Page): Promise<Measured> {
  let last = "";
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await measure(page));
        const same = now === last;
        last = now;
        return same;
      },
      { intervals: [60] },
    )
    .toBe(true);
  return JSON.parse(last);
}

for (const viewport of [
  { width: 1100, height: 680 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]) {
  test.describe(`split view at ${viewport.width}×${viewport.height}`, () => {
    test.use({ viewport });

    test("opens with the whole flow in the pane, clear of the controls", async ({ page }) => {
      await openSplit(page);
      expectWhole(await settled(page));
    });

    test("keeps its text readable, and no label on another or on a step's text", async ({
      page,
    }) => {
      await openSplit(page);
      let seen = 0;
      for (const [button, times] of [
        ["Zoom out", 4],
        ["Fit view", 1],
        ["Zoom in", 4],
      ] as const) {
        for (let i = 0; i < times; i++) {
          if (button !== "Zoom out" || i) await page.getByRole("button", { name: button }).click();
          const m = await settled(page);
          seen += m.labels.length;
          expectClear(m);
        }
      }
      expect(seen).toBeGreaterThan(20);
    });

    test("keeps a flow of 28 steps readable, or names its steps on hover and focus", async ({
      page,
    }) => {
      await seed(page, long);
      await openFlow(page, long.id);
      for (const tab of ["graph", "split"]) {
        await page.getByTestId(`tab-${tab}`).click();
        const m = await settled(page);
        expect(m.nodes).toHaveLength(28);
        expectClear(m);
        const step = page.getByTestId("node-step_04");
        const tip = page.getByRole("tooltip");
        if (!m.titles.some((t) => t.step === "node-step_04" && !t.cut)) {
          await step.hover();
          await expect(tip).toContainText("Choose how to go on after 3");
          await page.mouse.move(2, 2);
          await expect(tip).toHaveCount(0);
          await tabTo(page, step.getByRole("button", { name: /Choose how to go on after 3/ }));
          await expect(tip).toContainText("Choose how to go on after 3");
          await page.keyboard.press("Enter");
          await expect(page.getByLabel("Id", { exact: true })).toHaveValue("step_04");
          await page.keyboard.press("Escape");
        }
        for (let i = 0; i < 8; i++) {
          await page.getByRole("button", { name: "Zoom in" }).click();
          expectClear(await settled(page));
        }
        await page.getByRole("button", { name: "Fit view" }).click();
      }
    });

    for (const letters of ["the usual", "wide"]) {
      test(`a playbook of nine steps is whole and readable, with one label per outcome at its end, in ${letters} letters`, async ({
        page,
      }) => {
        if (letters === "wide") await wideLetters(page);
        await openPlaybook(page);
        const m = await settled(page);
        expectWhole(m, 10);
        expectClear(m);
        // It was 37% at 1280 while the main path drifted to the side.
        expect(await zoomOf(page)).toBeGreaterThanOrEqual(
          { 1100: 32, 1280: 44, 1440: 52 }[viewport.width]!,
        );
        for (const l of m.labels) {
          expect(l.left, l.name).toBeGreaterThanOrEqual(m.pane.left);
          expect(l.right, l.name).toBeLessThanOrEqual(m.pane.right);
          expect(l.bottom, l.name).toBeLessThanOrEqual(m.pane.bottom);
        }
        for (const zoom of ["Zoom out", "Fit view", "Zoom in", "Zoom in", "Zoom in"]) {
          // Near enough, the ports say it themselves.
          const said = (await page.locator('[data-testid="node-stack"] .port-label').count()) > 0;
          expect(await outcomesAtEnd(page), `before ${zoom}, ${await zoomOf(page)}%`).toEqual(
            said ? [] : ["denied", "exhausted", "pass"],
          );
          await page.getByRole("button", { name: zoom }).click();
          expectClear(await settled(page));
        }
      });
    }

    test("a crowded branch routes the case that was dragged, or none", async ({ page }) => {
      await seed(page, crowded);
      await openFlow(page, crowded.id);
      for (const tab of ["split", "graph"]) {
        await page.getByTestId(`tab-${tab}`).click();
        await page.getByRole("button", { name: "Fit view" }).click();
        await settled(page);
        for (const zoomIn of [0, 3]) {
          for (let i = 0; i < zoomIn; i++)
            await page.getByRole("button", { name: "Zoom in" }).click();
          await settled(page);
          const wrong = await page.evaluate(() => {
            const all = [
              ...document.querySelectorAll<HTMLElement>('[data-testid="node-pick"] .out-handle'),
            ];
            const xs = all.map((h) => h.getBoundingClientRect().x).sort((a, b) => a - b);
            const near = Math.min(...xs.slice(1).map((x, i) => x - xs[i]!));
            return (
              all
                .flatMap((h) => {
                  const r = h.getBoundingClientRect();
                  const at = (dx: number) =>
                    document
                      .elementFromPoint(r.left + r.width / 2 + dx, r.top + r.height / 2)
                      ?.closest<HTMLElement>(".port")
                      ?.querySelector<HTMLElement>(".out-handle")?.dataset.handleid;
                  // Almost halfway to the next port, where a port is large enough to press.
                  const edge = h.classList.contains("connectable") ? near / 2 - 1 : 0;
                  return [-edge, 0, edge].map((dx) => [h.dataset.handleid, at(dx)]);
                })
                // A port that the pane cuts off has nothing to press.
                .filter(([own, got]) => got !== undefined && own !== got)
            );
          });
          expect(wrong, `${tab}, zoomed in ${zoomIn} times`).toEqual([]);
        }
        await page.getByRole("button", { name: "Fit view" }).click();
        await settled(page);
        const isOpen = () =>
          page
            .locator('[data-testid="node-pick"] [data-handleid="case:0"]')
            .evaluate((h) => h.classList.contains("connectable"));
        let open = await isOpen();
        if (tab === "graph" && !open) {
          // The smallest window: zooming in gives the ports their room.
          await page.getByRole("button", { name: "Zoom in" }).click();
          await page.getByTestId("step-item-pick").click();
          await settled(page);
          open = await isOpen();
          expect(open).toBe(true);
        }
        const gotos = (doc: unknown) =>
          (doc as { cases: { goto: string }[] }).cases.map((c) => c.goto);
        const before = gotos(crowded.stages[0]);
        await drag(page, "case:0", "odd");
        expect(gotos((await stages(page))[0])).toEqual(open ? ["odd", ...before.slice(1)] : before);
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
      expect(wide.view).not.toBe(before.view);

      await page.getByRole("button", { name: "Zoom in" }).click();
      const zoomed = await settled(page);
      expect(zoomed.view).not.toBe(wide.view);
      await page.keyboard.press("ControlOrMeta+b");
      await expect(page.getByTestId("sidebar")).toBeVisible();
      expect((await settled(page)).view).toBe(zoomed.view);

      await page.getByRole("button", { name: "Fit view" }).click();
      expectWhole(await settled(page));
    });
  });
}

test("a panned graph stays where it was put when the pane changes", async ({ page }) => {
  await openSplit(page);
  const fitted = await settled(page);
  const pane = (await page.locator(".react-flow__pane").boundingBox())!;
  await page.mouse.move(pane.x + 6, pane.y + pane.height - 6);
  await page.mouse.down();
  await page.mouse.move(pane.x + 46, pane.y + pane.height - 36, { steps: 4 });
  await page.mouse.up();
  const panned = await settled(page);
  const [was, is] = [fitted, panned].map((m) => m.nodes.find((n) => n.name === "node-scan")!);
  expect(is!.left - was!.left).toBeCloseTo(40, 0);
  expect(is!.top - was!.top).toBeCloseTo(-30, 0);
  await page.getByRole("button", { name: "Hide the inspector" }).click();
  expect((await settled(page)).view).toBe(panned.view);
});

test("a step picked in the list stays in sight when the pane changes", async ({ page }) => {
  await openSplit(page);
  await settled(page);
  // Zoomed in, but not so far that the step is wider than the pane of the smallest window.
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByTestId("step-item-rejected").click();
  const inSight = async () => {
    const m = await settled(page);
    const n = m.nodes.find((x) => x.name === "node-rejected")!;
    expect(n.left).toBeGreaterThanOrEqual(m.pane.left);
    expect(n.top).toBeGreaterThanOrEqual(m.pane.top);
    expect(n.right).toBeLessThanOrEqual(m.pane.right);
    expect(n.bottom).toBeLessThanOrEqual(m.pane.bottom);
    return m;
  };
  const picked = await inSight();
  await page.getByRole("button", { name: "Hide the inspector" }).click();
  expect((await inSight()).view).toBe(picked.view);
  await page.getByRole("button", { name: "Show the inspector" }).click();
  await inSight();
  await page.setViewportSize({ width: 1200, height: 680 });
  await inSight();

  // Moved away from on purpose, it does not come back by itself.
  const pane = (await page.locator(".react-flow__pane").boundingBox())!;
  await page.mouse.move(pane.x + 6, pane.y + 6);
  await page.mouse.down();
  await page.mouse.move(pane.x + 6, pane.y + pane.height - 6, { steps: 4 });
  await page.mouse.up();
  const away = await settled(page);
  expect(away.view).not.toBe(picked.view);
  await page.getByRole("button", { name: "Hide the inspector" }).click();
  expect((await settled(page)).view).toBe(away.view);
});

test("a refused route says why with both side panels closed", async ({ page }) => {
  await seed(page, wordy);
  await openFlow(page, wordy.id);
  await page.getByTestId("node-again").click();
  await page.getByRole("button", { name: "Hide the inspector" }).click();
  await page.getByRole("button", { name: "Hide the sidebar" }).click();
  await settled(page);
  const a = (await page
    .locator('[data-testid="node-again"] [data-handleid="body"]')
    .boundingBox())!;
  const b = (await page.locator('[data-testid="node-end"] .in-handle').boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(page.getByRole("alert")).toContainText("loop body cannot end the flow");
  await expect(page.getByRole("alert")).toBeInViewport({ ratio: 1 });
});

for (const height of [680, 800]) {
  test(`wide letters fit their labels, and a very long tip stays in a ${height} px window`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: height === 680 ? 1100 : 1280, height });
    await seed(page, wordy);
    await openFlow(page, wordy.id);
    await page.getByTestId("tab-split").click();
    for (let i = 0; i < 3; i++) {
      expectClear(await settled(page));
      await page.getByRole("button", { name: "Zoom in" }).click();
    }
    await page.getByRole("button", { name: "Fit view" }).click();
    await settled(page);
    const port = page.getByRole("button", { name: /^choose: steps\.scan/ });
    await tabTo(page, port);
    const tip = page.getByRole("tooltip");
    await expect(tip).toContainText("== 59");
    const box = (await tip.boundingBox())!;
    const { width } = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    // What does not fit can be scrolled to from the keyboard.
    const over = await tip.evaluate((e) => e.scrollHeight - e.clientHeight);
    if (over > 1) {
      for (let i = 0; i < 40; i++) await page.keyboard.press("ArrowDown");
      expect(await tip.evaluate((e) => e.scrollTop)).toBeGreaterThanOrEqual(over - 1);
    }
  });
}

test("no route runs behind a step it has nothing to do with", async ({ page }) => {
  await seed(page, long, crowded);
  for (const id of [long.id, crowded.id, "sample.review"]) {
    await openFlow(page, id);
    await settled(page);
    const behind = await page.evaluate(() => {
      const boxes = [...document.querySelectorAll<HTMLElement>(".react-flow__node")].map((n) => ({
        id: n.dataset.id ?? "",
        r: n.getBoundingClientRect(),
      }));
      return [...document.querySelectorAll<SVGGElement>(".react-flow__edge")].flatMap((edge) => {
        const path = edge.querySelector<SVGPathElement>(".react-flow__edge-path")!;
        const [from, to] = (edge.dataset.id ?? "").replace(/#\d+$/, "").split("->");
        const toScreen = path.getScreenCTM()!;
        const length = path.getTotalLength();
        const hit = new Set<string>();
        for (let at = 0; at <= length; at += 4) {
          const p = path.getPointAtLength(at).matrixTransform(toScreen);
          for (const { id: step, r } of boxes) {
            if (step === from || step === to) continue;
            if (p.x > r.left && p.x < r.right && p.y > r.top && p.y < r.bottom) hit.add(step);
          }
        }
        return [...hit].map((step) => `${from} to ${to} behind ${step}`);
      });
    });
    expect(behind, id).toEqual([]);
  }
});

test("the keyboard reaches a condition where only names fit", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  await openSplit(page);
  await settled(page);
  await expect(page.getByTestId("node-any")).toHaveClass(/\bname\b/);
  await tabTo(page, page.getByRole("button", { name: `any: ${CONDITION}` }));
  await expect(page.getByRole("tooltip")).toContainText(CONDITION);
});

test("the tip belongs to what is hovered, then to what has the focus", async ({ page }) => {
  await openSplit(page);
  await settled(page);
  const tip = page.getByRole("tooltip");
  const described = page.locator('[aria-describedby="graph-tip"]');
  await expect(described).toHaveCount(0);
  await tabTo(page, page.getByRole("button", { name: `any: ${CONDITION}` }));
  await expect(tip).toContainText(CONDITION);
  await expect(described).toHaveCount(1);
  await page.locator('[data-testid="node-ask"] [data-handleid="approved"]').hover();
  await expect(tip).toContainText("approved");
  await expect(described).toHaveCount(1);
  await page.mouse.move(2, 2);
  await expect(tip).toContainText(CONDITION);
  await expect(described).toHaveCount(1);
  await expect(described).toHaveAccessibleName(`any: ${CONDITION}`);
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await expect(described).toHaveCount(0);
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
  await tabTo(page, port);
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

test("a step that runs again says on which outcomes, on hover and focus", async ({ page }) => {
  await openPlaybook(page);
  await settled(page);
  const mark = page.getByTestId("loop-fold");
  const tip = page.getByRole("tooltip");
  await mark.hover();
  await expect(tip).toContainText(/fail.*: runs this step again/);
  await page.mouse.move(2, 2);
  await expect(tip).toHaveCount(0);
  await tabTo(page, mark);
  await expect(tip).toContainText("runs this step again");
  // No line goes round the step for it.
  await expect(page.locator('[data-testid^="rf__edge-fold->fold"]')).toHaveCount(0);
});

for (const letters of ["the usual", "wide"]) {
  test(`every step of a playbook has its name under three notes in the smallest window, in ${letters} letters`, async ({
    page,
  }) => {
    if (letters === "wide") await wideLetters(page);
    await page.setViewportSize({ width: 1100, height: 680 });
    await openPlaybook(page);
    await page.getByTestId("version-select").selectOption("1.1.0");
    await page.getByTestId("tab-graph").click();
    await page.getByTestId("new-version").click();
    await page.getByTestId("part-quick-card").click();
    await page.getByLabel("Title").fill("Sample: make a better card");
    await page.getByTestId("part-paper-plane").click();
    await expect(page.getByTestId("raise-note")).toBeVisible();
    const m = await settled(page);
    expectWhole(m, 10);
    expectClear(m);
    await expect(page.locator(".step.shape")).toHaveCount(0);
    await expect(page.getByTestId("node-end")).toHaveText("End");
    expect(await outcomesAtEnd(page)).toEqual(["denied", "exhausted", "pass"]);
    for (const l of m.labels) expect(l.bottom, l.name).toBeLessThanOrEqual(m.pane.bottom);
  });
}

test("a flow too long for its pane opens where it starts, with its names, and stays put in an edit", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  await seed(page, long);
  await openFlow(page, long.id);
  await settled(page);
  const at = (id: string) => page.getByTestId(`node-${id}`).boundingBox();
  const pane = (await page.getByTestId("graph").boundingBox())!;
  const inPane = async (id: string) => {
    const b = (await at(id))!;
    return b.y >= pane.y && b.y + b.height <= pane.y + pane.height;
  };
  await expect(page.locator(".step.shape")).toHaveCount(0);
  await expect(page.getByTestId("node-step_01").locator(".step-id")).not.toHaveText("");
  expect(await inPane("step_01")).toBe(true);
  expect(await inPane("finish")).toBe(false);

  // A step picked further down comes into sight; what is typed about it does not move the graph.
  await page.getByTestId("step-item-step_20").click();
  await settled(page);
  expect(await inPane("step_20")).toBe(true);
  const before = await at("step_20");
  await page.getByTestId("inspector").getByLabel("Title").fill("Another title");
  await expect(page.getByTestId("node-step_20")).toContainText("Another");
  await settled(page);
  expect(await at("step_20")).toEqual(before);

  // The whole of it is still there for the person who zooms out.
  for (let i = 0; i < 9; i++) await page.getByRole("button", { name: "Zoom out" }).click();
  await settled(page);
  expect((await inPane("step_01")) && (await inPane("finish"))).toBe(true);
  await page.getByRole("button", { name: "Fit view" }).click();
  await settled(page);
  await expect(page.locator(".step.shape")).toHaveCount(0);
  expect(await inPane("step_20")).toBe(true);
});

test("the flows and the steps both keep room for a few rows in a low window", async ({ page }) => {
  await seed(page, long);
  await openFlow(page, long.id);
  for (const height of [900, 680, 600]) {
    await page.setViewportSize({ width: 1100, height });
    for (const list of [".flow-list", ".step-list"]) {
      const box = (await page.locator(list).boundingBox())!;
      // Three rows whole, as tall as the system draws them: Windows draws them taller.
      const row = (await page.locator(`${list} > li`).first().boundingBox())!;
      const rows = `${list} at ${height}: ${box.height} for rows of ${row.height}`;
      expect(box.height, rows).toBeGreaterThanOrEqual(Math.max(60, 3 * row.height));
    }
    // Both ends of the steps can be reached and clicked.
    for (const id of ["finish", "step_01"]) {
      await page.getByTestId(`step-item-${id}`).click();
      await expect(page.getByTestId(`step-item-${id}`)).toHaveClass(/selected/);
    }
  }
});

test("the end is a plain shape like the steps when it is too small for its word", async ({
  page,
}) => {
  await openPlaybook(page);
  await settled(page);
  const end = page.getByTestId("node-end");
  await expect(end).toHaveText("End");
  while (!/\bshape\b/.test((await page.getByTestId("node-measure").getAttribute("class"))!)) {
    await page.getByRole("button", { name: "Zoom out" }).click();
    await settled(page);
  }
  await expect(end).toHaveClass(/\bshape\b/);
  await expect(end).toHaveText("");
  // With no room left for the labels, the end itself says which outcomes lead to it.
  const tip = page.getByRole("tooltip");
  await end.hover();
  await expect(tip).toContainText("The end of the flow");
  await expect(tip).toContainText("pass: show, stack");
  await expect(tip).toContainText(/exhausted: measure, .*stack/);
  await page.mouse.move(2, 2);
  await expect(tip).toHaveCount(0);
  await tabTo(page, end.getByRole("button", { name: "The end of the flow" }));
  await expect(tip).toContainText("denied: shelve, stack");
});

/** The title can be read, and its badges and version picker are whole. */
async function expectTitleWhole(page: Page, badges: string[]) {
  const block = page.locator(".title-block");
  const edge = (await block.boundingBox())!;
  const right = edge.x + edge.width + 0.5;
  await expect(block.locator(".tag")).toHaveText(badges);
  for (const part of [
    ...(await block.locator(".tag").all()),
    page.getByTestId("flow-version"),
    page.getByTestId("version-select"),
  ]) {
    const box = (await part.boundingBox())!;
    expect(box.x + box.width, `${part}`).toBeLessThanOrEqual(right);
  }
  expect((await page.getByTestId("flow-title").boundingBox())!.width).toBeGreaterThan(70);
  // The picker is as wide as its own text needs.
  const [is, needs] = await page.getByTestId("version-select").evaluate((e) => {
    const is = e.getBoundingClientRect().width;
    (e as HTMLElement).style.flex = "none";
    const needs = e.getBoundingClientRect().width;
    (e as HTMLElement).style.flex = "";
    return [is, needs];
  });
  expect(is).toBeGreaterThanOrEqual(needs! - 0.5);
  const last = (await page.locator("#inspector-toggle").boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

for (const [width, height] of [
  [1100, 680],
  [1201, 800],
  // The smallest with every command in the bar.
  [1561, 900],
] as const) {
  test(`the title and the version picker have room at ${width}x${height} in wide letters`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await wideLetters(page);
    await openPlaybook(page);
    await page.getByTestId("version-select").selectOption("1.1.0");
    await expectTitleWhole(page, ["published"]);
    await page.getByTestId("new-version").click();
    await page.getByLabel("Title").fill("A plane with a longer name than any other plane has");
    await expectTitleWhole(page, ["new file", "unsaved"]);
  });

  test(`they have room next to the longest buttons at ${width}x${height} in wide letters`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await wideLetters(page);
    await openPlaybook(page);
    await page.getByTestId("version-select").selectOption("1.1.0");
    await page.getByTestId("new-version").click();
    await page.getByLabel("Title").fill("A plane with a longer name than any other plane has");
    // A change that breaks: the next version is a major one.
    await page.getByTestId("node-measure").click();
    const role = page.getByLabel("Role", { exact: true });
    const is = await role.inputValue();
    await role.selectOption(is === "reviewer" ? "implementer" : "reviewer");
    await page.getByRole("button", { name: "Raise them" }).click();
    await expect(page.getByTestId("save")).toHaveText(/^Save as \d+\.\d+\.\d+$/);
    for (const label of ["Not published…", "Confirm…", "Look on GitHub…", "Pull request…"]) {
      await page.getByTestId("publish-open").evaluate((e, text) => {
        e.textContent = text;
      }, label);
      await expectTitleWhole(page, ["new file", "unsaved"]);
    }
    const save = (await page.getByTestId("save").boundingBox())!;
    expect(save.height).toBeLessThan(40);
  });
}

test("the file commands fold into one menu in a small window", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await openPlaybook(page);
  const menu = page.getByRole("button", { name: "File", exact: true });
  const command = (name: string) => page.getByRole("button", { name: `${name}…`, exact: true });
  const names = ["Import", "Export", "Duplicate"];
  await expect(menu).toBeHidden();
  for (const name of names) await expect(command(name)).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 680 });
  for (const name of names) await expect(command(name)).toBeHidden();
  await menu.click();
  for (const name of names) await expect(command(name)).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(command("Import")).toBeHidden();
  await expect(menu).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(command("Import")).toBeFocused();
  await command("Duplicate").click();
  await expect(command("Import")).toBeHidden();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(menu).toBeFocused();
  // A click elsewhere closes it too.
  await menu.click();
  await page.getByTestId("flow-title").click();
  await expect(command("Import")).toBeHidden();
});

test("the good path has one colour, whatever the source calls it", async ({ page }) => {
  const color = (step: string, port: string) =>
    page
      .getByTestId(`node-${step}`)
      .getByRole("button", { name: `${step}: ${port}`, exact: true })
      .evaluate((e) => getComputedStyle(e).color);
  await openSplit(page);
  const [next, failed] = [await color("scan", "next"), await color("scan", "failed")];
  expect(next).not.toBe(failed);
  await openPlaybook(page);
  expect(await color("fly", "pass")).toBe(next);
  expect(await color("fly", "fail")).toBe(failed);
  expect(new Set([next, failed, await color("fly", "exhausted")]).size).toBe(3);
});

test("an issue uses the width of its pane in the smallest window", async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  await openPlaybook(page);
  const issue = page.locator(".issue").first();
  const [row, text] = [await issue.boundingBox(), await issue.locator(".msg").boundingBox()];
  expect(text!.width).toBeGreaterThan(row!.width * 0.85);
});

test("the controls over the graph stay beside the inspector in the smallest window", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 680 });
  await wideLetters(page);
  await openSplit(page);
  const room = (await page.locator(".tabbar").boundingBox())!;
  const last = (await page.getByRole("button", { name: /Add step/ }).boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual(room.x + room.width - 8);
  // That the JSON does not parse is said in the inspector, not between them.
  await page.locator(".cm-content").fill("{");
  await expect(page.getByTestId("stale-banner")).toBeVisible();
  await expect(page.getByTestId("stale")).toBeHidden();
});

test("two fields side by side stay level when one says what is wrong", async ({ page }) => {
  await openPlaybook(page);
  const plan = page.getByTestId("inspector").getByRole("group", { name: "Plan", exact: true });
  await plan.getByLabel("Revise at").fill("0.9");
  const wrong = plan.locator(".loosened");
  await expect(wrong).toContainText('may not be above "Pass at"');
  const [pass, revise, said] = [
    (await plan.getByLabel("Pass at").boundingBox())!,
    (await plan.getByLabel("Revise at").boundingBox())!,
    (await wrong.boundingBox())!,
  ];
  expect(Math.abs(pass.y - revise.y)).toBeLessThan(1);
  // Under the field it belongs to.
  expect(said.y).toBeGreaterThanOrEqual(revise.y + revise.height);
  expect(said.x).toBeGreaterThanOrEqual(revise.x - 1);
});
