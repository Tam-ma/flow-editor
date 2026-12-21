import { expect, type Page, test } from "@playwright/test";
import { SCENES } from "./scenes.ts";
import { faint, hovered, LEAST, tooFew } from "./seen.ts";

/**
 * The measuring itself: one fault of each kind is planted, and each must be caught. A check that
 * measures nothing finds nothing, and would say that all is well.
 */
const open = async (page: Page, name: string) => {
  await page.emulateMedia({ colorScheme: "light" });
  await SCENES.find((s) => s.name === name)?.go(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
};

/** What is found with a fault in the styles, and only then. */
async function planted<T>(page: Page, css: string, measure: () => Promise<T>): Promise<T> {
  const style = await page.addStyleTag({ content: css });
  const found = await measure();
  await style.evaluate((el) => el.parentNode?.removeChild(el));
  return found;
}

const kinds = async (page: Page, focus = false) => [
  ...new Set((await faint(page, focus)).faint.map((f) => f.what)),
];

/** Faults in the styles, by the scene that has the thing and the kind that must be found. */
const FAULTS: Record<string, [kind: string, css: string][]> = {
  graph: [
    ["text", ".step .step-id { color: var(--node) !important }"],
    ["text", ".react-flow__viewport { opacity: 0.01 !important }"],
    ["route", ".react-flow__edge-path { stroke: var(--graph) !important }"],
    ["route", ".react-flow__edge-path { stroke-opacity: 0.01 !important }"],
    ["route", ".react-flow__edges { opacity: 0.01 !important }"],
    ["end of a route", "marker polyline { stroke: none !important; fill: none !important }"],
    ["edge of a step", ".step { border-color: var(--graph) !important }"],
    ["kind of a step", ".step { border-left-color: var(--graph) !important }"],
    ["port", ".out-handle::after { background: var(--node) !important }"],
    ["port", ".in-handle { background: var(--node) !important }"],
    ["edge of a port", ".port-label { border-color: var(--node) !important }"],
    ["placeholder", "::placeholder { color: var(--side-2) !important }"],
    ["value", "textarea { color: var(--field) !important }"],
    ["edge of a control", ".inspector input { border: none !important }"],
    ["picture", ".topbar svg { opacity: 0.1 !important }"],
    ["picture", ".topbar svg rect { stroke: none !important; fill: none !important }"],
    ["picked", ".tab.active { box-shadow: none !important }"],
    ["picked", ".flow-item.open { border-color: transparent !important }"],
    ["picked", ".side-tabs .active { border-color: transparent !important }"],
  ],
  split: [["text", ".cm-line span { color: var(--code) !important }"]],
  "json-selection": [
    ["selection", ".cm-selectionLayer { filter: none !important }"],
    ["text", ".cm-selectionBackground { background: var(--json-string) !important }"],
  ],
  "issue-in-the-json": [
    ["mark", "[class*=cm-lint-marker-] { background-color: var(--gutter) !important }"],
    ["mark", ".sev { background: var(--panel) !important }"],
    ["ring of a step", ".step { box-shadow: none !important }"],
  ],
  "run-graph": [
    ["breakpoint", ".breakpoint span { background: none !important; border-color: transparent }"],
    ["mark", ".run-mark { background: var(--graph) !important; border-color: var(--graph) }"],
  ],
  "versions-compare-graph": [
    ["key", ".v-key line { stroke: var(--panel) !important }"],
    ["mark", ".step-mark { background: var(--graph) !important }"],
    ["ring of a step", ".step { outline-color: var(--graph) !important }"],
  ],
  connecting: [["route", ".react-flow__connection-path { stroke: var(--graph) !important }"]],
};

test.describe("the measuring catches what is planted", () => {
  for (const [scene, faults] of Object.entries(FAULTS))
    test(`in the styles, on ${scene}`, async ({ page }) => {
      await open(page, scene);
      expect(await kinds(page)).toEqual([]);
      for (const [kind, css] of faults)
        expect(await planted(page, css, () => kinds(page)), css).toContain(kind);
      // All of it is gone again: each was found for itself.
      expect(await kinds(page)).toEqual([]);
    });

  test("a list out of use that is white on white, a tick and a shape", async ({ page }) => {
    await open(page, "graph");
    const plant = (make: string) =>
      page.evaluate((html) => {
        const at = document.querySelector(".inspector") as HTMLElement;
        const holder = document.createElement("div");
        holder.id = "planted";
        holder.innerHTML = html;
        for (const el of holder.querySelectorAll<HTMLElement>("[data-as]"))
          el.style.cssText = el.dataset.as ?? "";
        document.getElementById("planted")?.remove();
        at.prepend(holder);
      }, make);
    const found = async () => (await faint(page)).faint.map((f) => `${f.what} ${f.where}`);
    const white = "color: white; -webkit-text-fill-color: white; background: white";
    await plant(`<select disabled data-as="${white}"><option>Not to be read</option></select>`);
    expect((await found()).join()).toContain("value select");
    await plant(`<input type="checkbox" checked data-as="background: white">`);
    expect((await found()).join()).toContain("tick input");
    await plant(`<svg width="20" height="20"><rect width="20" height="20" data-as="fill: white"/>
      <circle cx="9" cy="9" r="5"/></svg>`);
    expect((await found()).filter((f) => f.startsWith("picture"))).toEqual(['picture rect ""']);
    await plant(`<svg width="20" height="20"></svg>`);
    expect((await found()).join()).toContain("picture svg");
  });

  test("a focus that is not shown, is faint, or is cut off", async ({ page }) => {
    await open(page, "duplicate");
    const found = async () => (await faint(page, true)).faint.map((f) => `${f.what} ${f.colors}`);
    expect(await found()).toEqual([]);
    const none = "button:focus { outline: none !important }";
    expect((await planted(page, none, found)).join()).toContain("focus ");
    const pale = "button:focus { outline-color: var(--panel) !important }";
    expect((await planted(page, pale, found)).join()).toContain("focus #ffffff on #ffffff");
    const cut = "button { margin: 0 !important } div:has(> button) { overflow: hidden !important }";
    expect((await planted(page, cut, found)).join()).toMatch(/focus cut off: .*bottom/);
    expect(await found()).toEqual([]);
  });

  test("a focus at the edge of what scrolls, and under something else", async ({ page }) => {
    await open(page, "graph");
    const found = async () => (await faint(page, true)).faint.map((f) => f.colors).join();
    expect(await found()).toBe("");
    // A field half in view at the bottom of the inspector.
    const halfway = () =>
      page.locator(".inspector").evaluate((pane) => {
        pane.scrollTop = 0;
        const { bottom } = pane.getBoundingClientRect();
        const below = [...pane.querySelectorAll("input, textarea")]
          .map((el) => el.getBoundingClientRect())
          .find((at) => at.bottom > bottom + 20) as DOMRect;
        pane.scrollTop = below.bottom - bottom - 10;
      });
    await halfway();
    expect(await found()).toBe("");
    await halfway();
    const tight = "* { scroll-padding: 0 !important }";
    expect(await planted(page, tight, found)).toContain("cut off: bottom");
    // A band over the list of flows.
    await page.evaluate(() => {
      const band = document.createElement("div");
      band.id = "band";
      band.style.cssText = "position: fixed; z-index: 9; left: 0; top: 380px; width: 250px;";
      band.style.height = "60px";
      document.body.append(band);
    });
    expect(await found()).toMatch(/out of view|covered/);
    await page.evaluate(() => document.getElementById("band")?.remove());
    expect(await found()).toBe("");
  });

  test("a port without its name, though there is room for it", async ({ page }) => {
    await open(page, "exported");
    const named = await faint(page);
    expect(named.faint).toEqual([]);
    await page.locator('[data-testid="node-scan"] .port-label').evaluateAll((all) => {
      for (const el of all) el.classList.replace("port-label", "port-dot");
    });
    const { faint: found, counted } = await faint(page);
    expect(new Set(found.map((f) => `${f.what}: ${f.colors}`))).toEqual(
      new Set(["edge of a port: no name, though it has room"]),
    );
    // Each port counts still, with its name or without.
    expect(counted).toEqual(named.counted);
  });

  test("what the pointer hides, does nothing to, or makes look as if not picked", async ({
    page,
  }) => {
    await open(page, "graph");
    const clean = await hovered(page);
    expect([clean.faint, clean.still, clean.lost]).toEqual([[], [], []]);
    const pale = ".toolbar button:hover { color: var(--hover) !important }";
    const { faint: hidden } = await planted(page, pale, () => hovered(page));
    expect(hidden.map((f) => f.what)).toContain("text");
    const dead = ".toolbar button { background: none !important; border-color: gray !important }";
    const { still } = await planted(page, dead, () => hovered(page));
    // At 1440 px the file commands are folded into the File menu, the button the pointer is on.
    expect(still.join()).toContain(`"File"`);
    const plain = ".tab.active:hover { background: none !important }";
    const { lost } = await planted(page, plain, () => hovered(page));
    expect(lost.join()).toContain("Graph");
  });

  test("a page with nothing on it", async ({ page }) => {
    await page.goto("about:blank");
    const { counted } = await faint(page, false);
    for (const { name } of SCENES) {
      // Minimal first-run copying card only renders text, a progress bar, and the Settings link.
      const minKinds = name === "github-copying" ? 2 : 3;
      expect(tooFew(name, counted).length, name).toBeGreaterThan(minKinds);
    }
  });
});

/** Single-card first-run gate screens: intentionally minimal with 1-3 controls. */
const GATE_SCENES = new Set([
  "github-sign-in",
  "github-sign-in-code",
  "github-copying",
  "github-no-access",
]);

/** Read-only Details dialogs with a single Close button. */
const DETAILS_DIALOGS = new Set(["github-details", "github-fetch-failed-details"]);

test("every scene says how much there is to measure, and no scene too little", () => {
  expect(Object.keys(LEAST).sort()).toEqual(SCENES.map((s) => s.name).sort());
  for (const [name, least] of Object.entries(LEAST)) {
    if (GATE_SCENES.has(name)) {
      expect(least.text, name).toBeGreaterThanOrEqual(5);
      expect(least.focus, name).toBeGreaterThanOrEqual(1);
      expect(least.pointer, name).toBeGreaterThanOrEqual(1);
      if (name !== "github-copying") {
        expect(least["edge of a control"], name).toBeGreaterThanOrEqual(1);
      }
      continue;
    }
    if (DETAILS_DIALOGS.has(name)) {
      expect(least.text, name).toBeGreaterThanOrEqual(20);
      expect(least.focus, name).toBeGreaterThanOrEqual(1);
      expect(least["edge of a control"], name).toBeGreaterThanOrEqual(1);
      expect(least.pointer, name).toBeGreaterThanOrEqual(5);
      continue;
    }
    // Under a dialog nothing else can be seen: no picture of the window's own is counted then.
    const [text, stops] = least.picture ? [20, 7] : [3, 2];
    const minEdges = name === "github-offline" ? 6 : stops;
    expect(least.text, name).toBeGreaterThanOrEqual(text);
    expect(least.focus, name).toBeGreaterThanOrEqual(stops);
    expect(least["edge of a control"], name).toBeGreaterThanOrEqual(minEdges);
    expect(least.pointer, name).toBeGreaterThanOrEqual(5);
  }
});
