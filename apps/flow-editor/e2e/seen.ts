import type { Page } from "@playwright/test";

export interface Faint {
  what: string;
  where: string;
  ratio: number;
  need: number;
  colors: string;
}

/**
 * Measures what is drawn against what is behind it: text at 4.5:1, and what is no text but says
 * something (edges of controls, routes, ports, marks, what is selected or has the focus) at 3:1.
 * What is behind is worked out from the elements under the point, as a person would see them.
 * With `focus`, each thing the keyboard reaches gets the focus too, and shows it.
 */
export function faint(page: Page, focus = false): Promise<Faint[]> {
  return page.evaluate((withFocus) => {
    type Rgba = [number, number, number, number];
    const out = new Map<string, Faint>();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
    const known = new Map<string, Rgba>();
    const rgba = (css: string): Rgba => {
      let c = known.get(css);
      if (!c) {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        c = [r, g, b, a].map((v, i) => (i === 3 ? (v ?? 0) / 255 : (v ?? 0))) as Rgba;
        known.set(css, c);
      }
      return c;
    };
    const over = (top: Rgba, under: Rgba): Rgba => {
      const mix = (i: 0 | 1 | 2) => top[i] * top[3] + under[i] * (1 - top[3]);
      return [mix(0), mix(1), mix(2), 1];
    };
    const light = (c: Rgba) => {
      const [r, g, b] = c.slice(0, 3).map((v) => {
        const x = v / 255;
        return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a: Rgba, b: Rgba) => {
      const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x) as [number, number];
      return (hi + 0.05) / (lo + 0.05);
    };
    const COLOR = /(?:rgba?|color|oklab|oklch)\([^()]*\)/g;
    /** The fills of an element: its colour, or every colour of its pattern over that. */
    const fills = (el: Element): Rgba[] => {
      const s = getComputedStyle(el);
      const base = rgba(s.backgroundColor);
      const pattern = s.backgroundImage === "none" ? [] : (s.backgroundImage.match(COLOR) ?? []);
      return pattern.length ? pattern.map((p) => over(rgba(p), base)) : [base];
    };
    /** What is at a point under `el`, with the element's own fill or without it. */
    const behind = (x: number, y: number, el: Element, own: boolean): Rgba[] => {
      const all = document.elementsFromPoint(x, y);
      const at = all.indexOf(el);
      const stack = (at < 0 ? chain(el) : all.slice(at)).filter((e) => own || e !== el);
      let colors: Rgba[] = [];
      for (const e of stack) {
        const here = fills(e);
        colors = colors.length
          ? colors.flatMap((c) => here.map((h) => (c[3] === 1 ? c : h[3] ? mixed(c, h) : c)))
          : here.filter((h) => h[3] > 0);
        if (colors.length && colors.every((c) => c[3] === 1)) break;
      }
      const page: Rgba = [255, 255, 255, 1];
      return colors.length ? colors.map((c) => over(c, page)) : [page];
    };
    const mixed = (top: Rgba, under: Rgba): Rgba => {
      const a = top[3] + under[3] * (1 - top[3]);
      const m = (i: 0 | 1 | 2) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a;
      return [m(0), m(1), m(2), a];
    };
    const chain = (el: Element) => {
      const up: Element[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) up.push(e);
      return up;
    };
    const hex = (c: Rgba) =>
      `#${c
        .slice(0, 3)
        .map((v) => Math.round(v).toString(16).padStart(2, "0"))
        .join("")}`;
    const nameOf = (el: Element) => {
      const cls = (el.getAttribute("class") ?? "").trim().split(/\s+/).slice(0, 4).join(".");
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""}`;
    };
    const check = (what: string, el: Element, need: number, color: Rgba, backs: Rgba[]) => {
      // A colour that is see-through is seen over what is behind it.
      const worst = backs
        .map((b) => ({ b, r: ratio(over(color, b), b) }))
        .sort((p, q) => p.r - q.r)[0];
      if (!worst || worst.r >= need - 0.005) return;
      const where = nameOf(el);
      const key = `${what} ${where} ${hex(color)} ${hex(worst.b)}`;
      out.set(key, {
        what,
        where: `${where} "${(el.textContent ?? "").trim().slice(0, 30)}"`,
        ratio: Math.round(worst.r * 100) / 100,
        need,
        colors: `${hex(color)} on ${hex(worst.b)}`,
      });
    };
    /** Whether a point of the element is in the window and nothing lies over it. */
    const shown = (el: Element, x: number, y: number) => {
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
      const top = document.elementFromPoint(x, y);
      return !!top && (top === el || top.contains(el) || el.contains(top));
    };
    const visible = (el: Element) =>
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      !el.closest("[inert], .sr-only");
    const opacity = (el: Element) =>
      chain(el).reduce((o, e) => o * Number(getComputedStyle(e).opacity), 1);
    const inkOf = (el: Element, pseudo?: string): Rgba => {
      const s = getComputedStyle(el, pseudo);
      const c = rgba(s.webkitTextFillColor || s.color);
      return [c[0], c[1], c[2], c[3] * opacity(el)];
    };

    // Every text, where it is.
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = texts.nextNode(); n; n = texts.nextNode()) {
      const el = n.parentElement;
      if (!el || !n.textContent?.trim() || el.closest("svg, option, script") || !visible(el))
        continue;
      range.selectNodeContents(n);
      const r = range.getClientRects()[0];
      if (!r || r.width < 2 || r.height < 2) continue;
      const x = r.left + Math.min(r.width / 2, 12);
      const y = r.top + r.height / 2;
      if (!shown(el, x, y)) continue;
      check("text", el, 4.5, inkOf(el), behind(x, y, el, true));
    }

    const middle = (el: Element) => {
      const r = el.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2] as const;
    };
    /** What is around an element: what is behind it, without itself. */
    const around = (el: Element) => behind(...middle(el), el, false);

    const controls = "button, input, select, textarea";
    for (const el of document.querySelectorAll<HTMLElement>(controls)) {
      const [x, y] = middle(el);
      if (!visible(el) || !shown(el, x, y) || el.closest(".graph .port")) continue;
      const s = getComputedStyle(el);
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        const back = behind(x, y, el, true);
        if (el.matches("[type=checkbox], [type=radio]")) {
          const mark = getComputedStyle(el, "::before");
          if ((el as HTMLInputElement).checked)
            check("mark", el, 3, rgba(mark.backgroundColor), back);
        } else if (el.value) check("value", el, 4.5, inkOf(el), back);
        else if (el.placeholder) check("placeholder", el, 4.5, inkOf(el, "::placeholder"), back);
      }
      if (el.matches(".mode-pick select")) continue;
      // It is told from what is around it by its edge or by its fill.
      const edge = rgba(s.borderTopColor);
      const fill = rgba(s.backgroundColor);
      const bordered = Number.parseFloat(s.borderTopWidth) > 0 && edge[3] > 0;
      if (!bordered) continue;
      const backs = around(el);
      const filled = fill[3] === 1 && backs.every((b) => ratio(fill, b) >= 3);
      if (!filled) check("edge of a control", el, 3, edge, backs);
    }

    // Pictures in the colour of the text.
    for (const el of document.querySelectorAll("svg")) {
      const [x, y] = middle(el);
      if (!visible(el) || el.closest(".react-flow, .v-key") || !shown(el, x, y)) continue;
      check("picture", el, 3, rgba(getComputedStyle(el).color), behind(x, y, el, true));
    }

    // The graph: steps, routes, ports and marks, on the canvas and on a step.
    for (const graph of document.querySelectorAll(".react-flow")) {
      if (!visible(graph)) continue;
      const canvasColor = [rgba(getComputedStyle(graph).backgroundColor)];
      const stepColor = [...new Set([...graph.querySelectorAll(".step")].flatMap(fills).map(hex))];
      const both = [...canvasColor, ...stepColor.map(rgba)];
      for (const el of graph.querySelectorAll(
        ".react-flow__edge-path, .react-flow__connection-path",
      ))
        check("route", el, 3, rgba(getComputedStyle(el).stroke), canvasColor);
      for (const el of graph.querySelectorAll(".step")) {
        const s = getComputedStyle(el);
        check("edge of a step", el, 3, rgba(s.borderTopColor), canvasColor);
        check("kind of a step", el, 3, rgba(s.borderLeftColor), canvasColor);
        const ring = s.boxShadow.match(COLOR)?.[0];
        if (
          ring &&
          el.matches(
            ".selected, [data-mark], .has-errors, .ran-running, .ran-paused, .ran-waiting, .ran-differs",
          )
        )
          check("ring of a step", el, 3, rgba(ring), canvasColor);
        if (s.outlineStyle === "dashed")
          check("ring of a step", el, 3, rgba(s.outlineColor), canvasColor);
      }
      for (const el of graph.querySelectorAll(".out-handle"))
        check("port", el, 3, rgba(getComputedStyle(el, "::after").backgroundColor), both);
      for (const el of graph.querySelectorAll(".step:not(.shape) .in-handle"))
        check("port", el, 3, rgba(getComputedStyle(el).backgroundColor), both);
      for (const el of graph.querySelectorAll(".port-label"))
        check("edge of a port", el, 3, rgba(getComputedStyle(el).borderTopColor), both);
      for (const el of graph.querySelectorAll(".breakpoint span")) {
        const s = getComputedStyle(el);
        const set = !!el.closest(".set");
        check("breakpoint", el, 3, rgba(set ? s.backgroundColor : s.borderTopColor), both);
      }
      for (const el of graph.querySelectorAll(".run-mark, .step-mark, .step-flag")) {
        const s = getComputedStyle(el);
        const bordered = Number.parseFloat(s.borderTopWidth) > 0;
        const under = [...canvasColor, ...fills(el.closest(".step") as Element)];
        check("mark", el, 3, rgba(bordered ? s.borderTopColor : s.backgroundColor), under);
      }
      for (const el of graph.querySelectorAll(".end-node.shape"))
        check("the end", el, 3, rgba(getComputedStyle(el).borderTopColor), canvasColor);
    }
    for (const el of document.querySelectorAll(".sev, .run-dot, .dirty-dot"))
      if (visible(el)) check("mark", el, 3, rgba(getComputedStyle(el).backgroundColor), around(el));
    for (const el of document.querySelectorAll(".v-key line"))
      check("key", el, 3, rgba(getComputedStyle(el).stroke), around(el.closest("svg") as Element));
    for (const el of document.querySelectorAll("[class*=cm-lint-marker-]"))
      check("mark", el, 3, rgba(getComputedStyle(el).backgroundColor), around(el));

    // What is picked, by its edge or the line beside it.
    for (const el of document.querySelectorAll(
      ".sidebar .open, .sidebar .active, .step-item.selected",
    ))
      if (visible(el))
        check("picked", el, 3, rgba(getComputedStyle(el).borderTopColor), around(el));
    for (const el of document.querySelectorAll(
      ".side-tabs .active, .run-tabs .active, .v-page.active",
    ))
      if (visible(el))
        check("picked", el, 3, rgba(getComputedStyle(el).borderBottomColor), around(el));
    for (const el of document.querySelectorAll(
      ".tab.active, .run-steps li.open, .v-row.open, .ch-pick.on, .run-compare tr.first",
    )) {
      const ring = getComputedStyle(el).boxShadow.match(COLOR)?.[0];
      if (visible(el)) check("picked", el, 3, rgba(ring ?? "transparent"), around(el));
    }

    if (withFocus) {
      const before = document.activeElement as HTMLElement | null;
      const stops = "button, input, select, textarea, summary, [tabindex='0'], .cm-content";
      for (const el of document.querySelectorAll<HTMLElement>(stops)) {
        if (!visible(el) && !el.matches(".mode-pick select")) continue;
        if (el.matches(":disabled") || el.tabIndex < 0) continue;
        (document.activeElement as HTMLElement | null)?.blur();
        el.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
        if (document.activeElement !== el) continue;
        const holder = el.closest(".mode-pick, .cm-editor") ?? el;
        const s = getComputedStyle(holder);
        const [x, y] = middle(holder);
        if (!shown(holder, x, y)) continue;
        const ring = s.outlineStyle === "solid" && Number.parseFloat(s.outlineWidth) >= 2;
        // Inside, the ring is on the element's own fill; outside, on what is around it.
        const inside = Number.parseFloat(s.outlineOffset) < 0;
        check(
          "focus",
          holder,
          3,
          ring ? rgba(s.outlineColor) : [0, 0, 0, 0],
          inside ? behind(x, y, holder, true) : around(holder.closest(".end-node") ?? holder),
        );
      }
      before?.focus?.({ preventScroll: true });
    }
    return [...out.values()].sort((a, b) => a.ratio / a.need - b.ratio / b.need);
  }, focus);
}

/** What is picked already has nothing more to do under the pointer. */
const PICKED = ".active, .open, .on, .selected";

/** What the pointer can be on. */
const POINTED = "button, summary, .mode-pick, .out-handle.connectable, input, select, textarea";

/** How each of them looks, with what is in it: null where it does nothing or is not in view. */
const looks = (page: Page) =>
  page.evaluate(
    ([pointed, picked]) => {
      const of = (el: Element, pseudo?: string) => {
        const s = getComputedStyle(el, pseudo);
        const { color, backgroundColor, borderTopColor, boxShadow, outline, textDecorationLine } =
          s;
        return [color, backgroundColor, borderTopColor, boxShadow, outline, textDecorationLine];
      };
      return [...document.querySelectorAll(pointed)].map((el) => {
        const typed = el.matches(`input, select, textarea, ${picked}`);
        if (typed || el.matches(":disabled") || !el.checkVisibility()) return null;
        const name = `${el.tagName.toLowerCase()}.${(el.getAttribute("class") ?? "").trim()}`;
        const all = [el, ...el.querySelectorAll("*")].flatMap((e) => [
          ...of(e),
          ...of(e, "::after"),
        ]);
        return { name: `${name} "${(el.textContent ?? "").trim().slice(0, 30)}"`, as: all.join() };
      });
    },
    [POINTED, PICKED] as const,
  );

/**
 * The page with the pointer on everything at once, which Chromium can draw: what is hard to see
 * then, and what does not answer the pointer.
 */
export async function hovered(page: Page): Promise<{ faint: Faint[]; still: string[] }> {
  await page.mouse.move(0, 0);
  await page.mouse.move(0, (page.viewportSize()?.height ?? 900) - 1);
  const before = await looks(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", {
    nodeId: root.nodeId,
    selector: POINTED,
  });
  for (const nodeId of nodeIds)
    await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: ["hover"] });
  const after = await looks(page);
  const found = await faint(page);
  await cdp.detach();
  const still = before.flatMap((b, i) => (b && b.as === after[i]?.as ? [b.name] : []));
  return { faint: found, still: [...new Set(still)] };
}
