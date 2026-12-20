import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";

export interface Faint {
  what: string;
  where: string;
  ratio: number;
  need: number;
  colors: string;
}

/** What is hard to see, and how many things of each kind were measured to say so. */
export interface Seen {
  faint: Faint[];
  counted: Record<string, number>;
}

/**
 * The least that is measured in each scene, of each kind: about 70% of what there was when it was
 * written. With less, the scene is not what it says, or the measuring misses something.
 */
export const LEAST: Record<string, Record<string, number>> = JSON.parse(
  readFileSync(new URL("./seen.least.json", import.meta.url), "utf8"),
);

/** What there was too little of to say anything about the scene. */
export const tooFew = (scene: string, counted: Record<string, number>) =>
  Object.entries(LEAST[scene] ?? {}).flatMap(([kind, n]) =>
    (counted[kind] ?? 0) < n ? [`${kind}: ${counted[kind] ?? 0} of at least ${n}`] : [],
  );

/**
 * Measures what is drawn against what is behind it: text at 4.5:1, and what is no text but says
 * something (edges of controls, routes, ports, marks, what is selected or has the focus) at 3:1.
 * What is behind is worked out from the elements under the point, as a person would see them, and
 * what is see-through, or in something that is, is measured as it looks then.
 * With `focus`, each thing the keyboard reaches gets the focus too, as the keyboard gives it: what
 * is out of view is brought into it, and the whole ring shows.
 */
export function faint(page: Page, focus = false): Promise<Seen> {
  return page.evaluate(async (withFocus) => {
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    // A graph shows its steps once it has measured them: what it draws is measured then.
    for (let n = 0; n < 60; n++) {
      const nodes = [...document.querySelectorAll(".react-flow__node")];
      if (nodes.every((el) => getComputedStyle(el).visibility !== "hidden")) break;
      await frame();
    }
    type Rgba = [number, number, number, number];
    /** A colour, and the element it is drawn by. */
    interface Layer {
      color: Rgba;
      of: Element;
    }
    /** All that is drawn at a point, from the lowest up. */
    type Layers = Layer[];

    // ---------- colours ----------
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
    const known = new Map<string, Rgba>();
    const rgba = (css: string): Rgba => {
      let c = known.get(css);
      if (!c) {
        ctx.clearRect(0, 0, 1, 1);
        // What is no colour, as the `none` of a shape, leaves the one before.
        ctx.fillStyle = "transparent";
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        c = [r, g, b, a].map((v, i) => (i === 3 ? (v ?? 0) / 255 : (v ?? 0))) as Rgba;
        known.set(css, c);
      }
      return c;
    };
    const NOTHING: Rgba = [0, 0, 0, 0];
    const times = (c: Rgba, by: number): Rgba => [c[0], c[1], c[2], c[3] * by];
    const over = (top: Rgba, under: Rgba): Rgba => {
      const a = top[3] + under[3] * (1 - top[3]);
      if (!a) return NOTHING;
      const m = (i: 0 | 1 | 2) => (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a;
      return [m(0), m(1), m(2), a];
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
    const hex = (c: Rgba) =>
      `#${c
        .slice(0, 3)
        .map((v) => Math.round(v).toString(16).padStart(2, "0"))
        .join("")}`;
    const COLOR = /(?:rgba?|color|oklab|oklch)\([^()]*\)/g;
    const firstOf = (css: string) => rgba(css.match(COLOR)?.[0] ?? "transparent");

    // ---------- what is drawn at a point ----------
    const chain = (el: Element) => {
      const up: Element[] = [];
      for (let e: Element | null = el; e; e = e.parentElement) up.push(e);
      return up;
    };
    const opacity = (el: Element) => Number(getComputedStyle(el).opacity);
    const seeThrough = new Map<Element, Element[]>();
    /** The see-through elements it is in, itself too, from the outermost in. */
    const within = (el: Element) => {
      let all = seeThrough.get(el);
      if (!all) {
        all = chain(el)
          .filter((e) => opacity(e) < 1)
          .reverse();
        seeThrough.set(el, all);
      }
      return all;
    };
    /** The colour that is seen: what is in a see-through element fades as one. */
    const painted = (layers: Layers, depth = 0): Rgba => {
      let seen = NOTHING;
      for (let i = 0; i < layers.length; ) {
        const { color, of } = layers[i] as Layer;
        const group = within(of)[depth];
        let next = i + 1;
        if (group) {
          while (next < layers.length && within((layers[next] as Layer).of)[depth] === group)
            next++;
          seen = over(times(painted(layers.slice(i, next), depth + 1), opacity(group)), seen);
        } else seen = over(color, seen);
        i = next;
      }
      return seen;
    };
    /** The fills of an element: its colour, or every colour of its pattern over that. */
    const fills = (el: Element): Rgba[] => {
      const s = getComputedStyle(el);
      const base = rgba(s.backgroundColor);
      const pattern = s.backgroundImage === "none" ? [] : (s.backgroundImage.match(COLOR) ?? []);
      return pattern.length ? pattern.map((p) => over(rgba(p), base)) : [base];
    };
    const PAPER: Layer = { color: [255, 255, 255, 1], of: document.documentElement };
    const selected = [...document.querySelectorAll(".cm-selectionBackground")].map((el) => ({
      el,
      r: el.getBoundingClientRect(),
    }));
    /**
     * What is at a point under `el`, with the element's own fill or without it: more than one,
     * where a fill is a pattern.
     */
    const behind = (x: number, y: number, el: Element, own: boolean): Layers[] => {
      const all = document.elementsFromPoint(x, y);
      const at = all.indexOf(el);
      const stack = (at < 0 ? chain(el) : all.slice(at)).filter((e) => own || e !== el);
      // What is selected in the JSON is drawn under the text, where no point finds it.
      const text = stack.findIndex((e) => e.matches(".cm-content"));
      const hit = selected.find(
        ({ r }) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom,
      );
      if (text >= 0 && hit) stack.splice(text + 1, 0, hit.el);
      let ways: Layers[] = [[]];
      for (const of of stack) {
        const here = fills(of).filter((c) => c[3] > 0);
        if (!here.length) continue;
        ways = ways.flatMap((w) => here.map((color) => [{ color, of }, ...w]));
        if (here.every((c) => c[3] === 1) && !within(of).length) return ways;
      }
      return ways.map((w) => [PAPER, ...w]);
    };

    // ---------- the measuring ----------
    const out = new Map<string, Faint>();
    const counted: Record<string, number> = {};
    const nameOf = (el: Element) => {
      const cls = (el.getAttribute("class") ?? "").trim().split(/\s+/).slice(0, 4).join(".");
      return `${el.tagName.toLowerCase()}${cls ? `.${cls}` : ""}`;
    };
    const tell = (what: string, el: Element, ratio: number, need: number, colors: string) => {
      const where = nameOf(el);
      out.set(`${what} ${where} ${colors}`, {
        what,
        where: `${where} "${(el.textContent ?? "").trim().slice(0, 30)}"`,
        ratio: Math.round(ratio * 100) / 100,
        need,
        colors,
      });
    };
    /** Holds one thing against all that is behind it. Of more colours, the clearest tells it. */
    const measure = (what: string, el: Element, need: number, ink: Rgba[], backs: Layers[]) => {
      for (const back of backs) {
        const under = painted(back);
        const [best] = ink
          .map((color) => {
            const seen = painted([...back, { color, of: el }]);
            return { seen, r: ratio(seen, under) };
          })
          .sort((a, b) => b.r - a.r);
        if (best && best.r < need - 0.005)
          tell(what, el, best.r, need, `${hex(best.seen)} on ${hex(under)}`);
      }
    };
    const count = (what: string) => {
      counted[what] = (counted[what] ?? 0) + 1;
    };
    const check = (what: string, el: Element, need: number, ink: Rgba[], backs: Layers[]) => {
      count(what);
      measure(what, el, need, ink.length ? ink : [NOTHING], backs);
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
    const seenIn = (root: ParentNode, which: string) =>
      [...root.querySelectorAll(which)].filter(visible);
    const inkOf = (el: Element, pseudo?: string): Rgba => {
      const s = getComputedStyle(el, pseudo);
      return rgba(s.webkitTextFillColor || s.color);
    };

    // Every text, where it is: at both ends and in the middle of each of its lines.
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let n = texts.nextNode(); n; n = texts.nextNode()) {
      const el = n.parentElement;
      if (!el || !n.textContent?.trim() || el.closest("option, script") || !visible(el)) continue;
      const ink = [el.closest("svg") ? rgba(getComputedStyle(el).fill) : inkOf(el)];
      range.selectNodeContents(n);
      let any = false;
      for (const r of range.getClientRects()) {
        if (r.width < 2 || r.height < 2) continue;
        const y = r.top + r.height / 2;
        for (const x of [r.left + 1, r.left + r.width / 2, r.right - 1]) {
          if (!shown(el, x, y)) continue;
          measure("text", el, 4.5, ink, behind(x, y, el, true));
          any = true;
        }
      }
      if (any) count("text");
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
      const own = behind(x, y, el, true);
      if (el.matches("[type=checkbox], [type=radio]")) {
        if ((el as HTMLInputElement).checked)
          check("tick", el, 3, [rgba(getComputedStyle(el, "::before").backgroundColor)], own);
      } else if (el instanceof HTMLSelectElement) {
        if (el.selectedOptions[0]?.text.trim()) check("value", el, 4.5, [inkOf(el)], own);
      } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        if (el.value) check("value", el, 4.5, [inkOf(el)], own);
        else if (el.placeholder) check("placeholder", el, 4.5, [inkOf(el, "::placeholder")], own);
      }
      // It is told from what is around it by its edge or by its fill. A button may do with its
      // words; what is filled in may not.
      const edge = Number.parseFloat(s.borderTopWidth) > 0 ? rgba(s.borderTopColor) : NOTHING;
      const fill = rgba(s.backgroundColor);
      if (el.matches("button") && !edge[3]) continue;
      check("edge of a control", el, 3, fill[3] === 1 ? [edge, fill] : [edge], around(el));
    }

    // Pictures, by what each of their shapes is filled or drawn with.
    const strokeOf = (s: CSSStyleDeclaration) =>
      Number.parseFloat(s.strokeWidth) > 0
        ? times(rgba(s.stroke), Number(s.strokeOpacity))
        : NOTHING;
    const inksOf = (el: Element) => {
      const s = getComputedStyle(el);
      // A line has no inside, whatever its fill says.
      const fill = el.matches("line") ? NOTHING : times(rgba(s.fill), Number(s.fillOpacity));
      return [fill, strokeOf(s)].filter((c) => c[3] > 0);
    };
    const shapes = "path, rect, circle, ellipse, line, polyline, polygon, use";
    const drawn = ".react-flow__edges, .react-flow__background, .react-flow__connection, defs *";
    for (const el of document.querySelectorAll("svg")) {
      const [x, y] = middle(el);
      if (!visible(el) || el.matches(`${drawn}, .react-flow__marker`) || el.closest(drawn))
        continue;
      if (!shown(el, x, y)) continue;
      const kind = el.closest(".v-key") ? "key" : "picture";
      const parts = [...el.querySelectorAll(shapes)].filter((e) => !e.closest("defs"));
      // One with nothing in it is not seen at all.
      if (!parts.length) check(kind, el, 3, [], behind(x, y, el, true));
      for (const part of parts) check(kind, part, 3, inksOf(part), behind(x, y, el, true));
    }

    /**
     * Whether the names of a step's ports have room, as they are drawn: 10 px on screen at least,
     * cut at 84, beside each other under the step, and clear of the step's own name.
     */
    const haveRoom = (step: Element, names: Element[]) => {
      if (step.matches(".shape")) return false;
      const box = step.getBoundingClientRect();
      const zoom = box.width / (step as HTMLElement).offsetWidth;
      const size = Math.max(1, zoom);
      ctx.font = `600 10px ${getComputedStyle(document.body).fontFamily}`;
      const at = names.map((el) => {
        const name = (el.getAttribute("aria-label") ?? "").split(": ").slice(1).join(": ");
        const half = ((Math.min(84, ctx.measureText(name).width) + 12) * size) / 2;
        const port = el.parentElement?.getBoundingClientRect().left ?? 0;
        return { left: port - half, right: port + half };
      });
      const reach = 18 * zoom;
      // The step's edge, its padding of 5 px when the names of its ports are shown (a step with its
      // name alone has none, as the name is in the middle then), and the line of its name. The
      // names of the ports end 70 px below the step's inside top, as styles.css puts them, and are
      // their letters' line and two edges of 1 px tall.
      const edge = Number.parseFloat(getComputedStyle(step).borderTopWidth);
      const title = step.querySelector(".step-id") as Element;
      const line = Number.parseFloat(getComputedStyle(title).lineHeight);
      const name = (edge + 5 + line) * zoom;
      const portNames = (edge + 70 - 2) * zoom - 10 * 1.35 * size;
      return (
        at.every((p, i) => p.right < (at[i + 1]?.left ?? Number.POSITIVE_INFINITY)) &&
        (at[0]?.left ?? 0) >= box.left - reach &&
        (at.at(-1)?.right ?? 0) <= box.right + reach &&
        name <= portNames
      );
    };

    // The graph: steps, routes, ports and marks, on the canvas and on a step.
    for (const graph of document.querySelectorAll(".react-flow")) {
      if (!visible(graph)) continue;
      const on = (color: Rgba): Layers => [
        PAPER,
        { color: rgba(getComputedStyle(graph).backgroundColor), of: graph },
        { color, of: graph },
      ];
      const bare = [on(NOTHING)];
      const stepColor = [...new Set([...graph.querySelectorAll(".step")].flatMap(fills).map(hex))];
      const both = [...bare, ...stepColor.map((c) => on(rgba(c)))];
      for (const el of seenIn(graph, ".react-flow__edge-path, .react-flow__connection-path"))
        check("route", el, 3, [strokeOf(getComputedStyle(el))], bare);
      for (const el of graph.querySelectorAll("marker polyline"))
        check("end of a route", el, 3, inksOf(el), bare);
      for (const el of seenIn(graph, ".step")) {
        const s = getComputedStyle(el);
        check("edge of a step", el, 3, [rgba(s.borderTopColor)], bare);
        check("kind of a step", el, 3, [rgba(s.borderLeftColor)], bare);
        const marked =
          ".selected, [data-mark], .has-errors, .ran-running, .ran-paused, .ran-waiting, .ran-differs";
        const dashed = s.outlineStyle === "dashed" ? [rgba(s.outlineColor)] : [];
        if (dashed.length || el.matches(marked))
          check("ring of a step", el, 3, dashed.length ? dashed : [firstOf(s.boxShadow)], bare);
      }
      for (const el of seenIn(graph, ".out-handle"))
        check("port", el, 3, [rgba(getComputedStyle(el, "::after").backgroundColor)], both);
      for (const el of seenIn(graph, ".step:not(.shape) .in-handle"))
        check("port", el, 3, [rgba(getComputedStyle(el).backgroundColor)], both);
      // How many ports have room for their name depends on the letters: each port counts, by its
      // name or by the reason why there is only its dot.
      for (const step of seenIn(graph, ".step")) {
        const names = seenIn(step, ".port-button");
        for (const el of names)
          if (el.matches(".port-label"))
            check("edge of a port", el, 3, [rgba(getComputedStyle(el).borderTopColor)], both);
          else {
            count("edge of a port");
            if (haveRoom(step, names))
              tell("edge of a port", el, 0, 3, "no name, though it has room");
          }
      }
      for (const el of seenIn(graph, ".breakpoint span")) {
        const s = getComputedStyle(el);
        const set = !!el.closest(".set");
        check("breakpoint", el, 3, [rgba(set ? s.backgroundColor : s.borderTopColor)], both);
      }
      for (const el of seenIn(graph, ".run-mark, .step-mark, .step-flag")) {
        const s = getComputedStyle(el);
        const bordered = Number.parseFloat(s.borderTopWidth) > 0;
        const under = [...bare, ...fills(el.closest(".step") as Element).map(on)];
        check("mark", el, 3, [rgba(bordered ? s.borderTopColor : s.backgroundColor)], under);
      }
      for (const el of seenIn(graph, ".end-node.shape"))
        check("the end", el, 3, [rgba(getComputedStyle(el).borderTopColor)], bare);
    }
    for (const el of seenIn(document, ".sev, .run-dot, .dirty-dot, [class*=cm-lint-marker-]"))
      check("mark", el, 3, [rgba(getComputedStyle(el).backgroundColor)], around(el));

    // What is picked, by its edge or the line beside it.
    const picks: [string, (s: CSSStyleDeclaration) => Rgba][] = [
      [".sidebar .open, .sidebar .active, .step-item.selected", (s) => rgba(s.borderTopColor)],
      [".side-tabs .active, .run-tabs .active, .v-page.active", (s) => rgba(s.borderBottomColor)],
      [
        ".tab.active, .run-steps li.open, .v-row.open, .ch-pick.on, .run-compare tr.first",
        (s) => firstOf(s.boxShadow),
      ],
    ];
    for (const [which, ink] of picks)
      for (const el of seenIn(document, which))
        check("picked", el, 3, [ink(getComputedStyle(el))], around(el));

    // What is selected in the JSON, by its fill or the edge around it, against the code beside it.
    for (const { el } of selected) {
      if (!visible(el)) continue;
      const layer = getComputedStyle(el.parentElement as Element);
      const editor = el.closest(".cm-editor") as Element;
      const code = fills(editor).map((color) => [PAPER, { color, of: editor }]);
      check("selection", el, 3, [...fills(el), firstOf(layer.filter)], code);
    }

    if (withFocus) {
      /** The sides of a ring that are cut off, though the element itself is in view there. */
      const cutOff = (el: Element, reach: number) => {
        const r = el.getBoundingClientRect();
        const ring = reach * (r.width / ((el as HTMLElement).offsetWidth || r.width));
        const cut = new Set<string>();
        const clip = (box: Omit<DOMRect, "toJSON" | "x" | "y" | "width" | "height">) => {
          const side = (name: string, left: number) => {
            if (left > -0.5 && left < ring - 1) cut.add(name);
          };
          side("left", r.left - box.left);
          side("top", r.top - box.top);
          side("right", box.right - r.right);
          side("bottom", box.bottom - r.bottom);
        };
        let { position } = getComputedStyle(el);
        for (let e = el.parentElement; e && position !== "fixed"; e = e.parentElement) {
          const s = getComputedStyle(e);
          const holds = s.position !== "static" || s.transform !== "none";
          // What is placed from further out is not cut off by what it passes.
          if (position === "absolute" && !holds) continue;
          position = s.position;
          const [x, y] = [s.overflowX !== "visible", s.overflowY !== "visible"];
          if (!x && !y) continue;
          const b = e.getBoundingClientRect();
          const k = b.width / (e.offsetWidth || b.width);
          const [left, top] = [b.left + e.clientLeft * k, b.top + e.clientTop * k];
          clip({
            left: x ? left : Number.NEGATIVE_INFINITY,
            right: x ? left + e.clientWidth * k : Number.POSITIVE_INFINITY,
            top: y ? top : Number.NEGATIVE_INFINITY,
            bottom: y ? top + e.clientHeight * k : Number.POSITIVE_INFINITY,
          });
        }
        clip({ left: 0, top: 0, right: innerWidth, bottom: innerHeight });
        return [...cut];
      };
      /** The sides of it that something else lies over, `at` its ring where that is inside. */
      const covered = (el: Element, part: Element, at: number) => {
        const r = el.getBoundingClientRect();
        const inset = Math.max(3, at * (r.width / ((el as HTMLElement).offsetWidth || r.width)));
        const [x, y] = middle(el);
        const sides = { left: [r.left + inset, y], top: [x, r.top + inset] } as Record<
          string,
          number[]
        >;
        Object.assign(sides, { right: [r.right - inset, y], bottom: [x, r.bottom - inset] });
        return Object.entries(sides).flatMap(([side, [a, b]]) =>
          shown(part, a as number, b as number) ? [] : [side],
        );
      };
      /** The graph brings what has the focus into view, which takes it a moment. */
      const settle = async (view: HTMLElement) => {
        for (let same = 0, was = "", n = 0; same < 5 && n < 60; n++) {
          await frame();
          same = view.style.transform === was ? same + 1 : 0;
          was = view.style.transform;
        }
      };
      const before = document.activeElement as HTMLElement | null;
      // From here on the focus is the keyboard's.
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
      const stops = "button, input, select, textarea, summary, [tabindex='0'], .cm-content";
      for (const el of document.querySelectorAll<HTMLElement>(stops)) {
        if (!visible(el) && !el.matches(".mode-pick select")) continue;
        if (el.matches(":disabled") || el.tabIndex < 0) continue;
        (document.activeElement as HTMLElement | null)?.blur();
        el.focus({ focusVisible: true } as FocusOptions);
        if (document.activeElement !== el) continue;
        const holder = el.closest(".mode-pick, .cm-editor") ?? el;
        const s = getComputedStyle(holder);
        const width = Number.parseFloat(s.outlineWidth);
        const offset = Number.parseFloat(s.outlineOffset);
        // The dot of a port and the top of the end lie over their own buttons.
        const part = el.closest(".port, .end-node") ?? holder;
        const missing = () => {
          const over = covered(holder, part, -offset);
          if (!shown(part, ...middle(holder))) return "out of view";
          const cut = cutOff(holder, offset + width);
          if (cut.length) return `cut off: ${cut.join(", ")}`;
          return over.length ? `covered: ${over.join(", ")}` : "";
        };
        let wrong = missing();
        const view = el.closest<HTMLElement>(".react-flow__viewport");
        if (wrong && view) {
          await settle(view);
          wrong = missing();
        }
        if (wrong) tell("focus", holder, 0, 3, wrong);
        if (wrong === "out of view") continue;
        const ring = s.outlineStyle === "solid" && width >= 2;
        const [x, y] = middle(holder);
        // Inside, the ring is on the element's own fill; outside, on what is around it.
        check(
          "focus",
          holder,
          3,
          ring ? [rgba(s.outlineColor)] : [],
          offset < 0 ? behind(x, y, holder, true) : around(holder.closest(".end-node") ?? holder),
        );
      }
      before?.focus?.({ preventScroll: true });
    }
    const faint = [...out.values()].sort((a, b) => a.ratio / a.need - b.ratio / b.need);
    // The focus may move the graph: what else there is, is counted without it.
    return { faint, counted: withFocus ? { focus: counted.focus ?? 0 } : counted };
  }, focus);
}

/** What is picked already has nothing more to do under the pointer, and still looks picked. */
const PICKED = ".active, .open, .on, .selected";

/** What the pointer can be on. */
const POINTED = "button, summary, .mode-pick, .out-handle.connectable, input, select, textarea";

/**
 * How each of them looks, with what is in it: null where it does nothing or is not in view. And
 * what tells that a thing is picked.
 */
const looks = (page: Page) =>
  page.evaluate(
    ([pointed, picked]) => {
      const of = (el: Element, pseudo?: string) => {
        const s = getComputedStyle(el, pseudo);
        const { color, backgroundColor, borderTopColor, boxShadow, outline, textDecorationLine } =
          s;
        return [color, backgroundColor, borderTopColor, boxShadow, outline, textDecorationLine];
      };
      const named = (el: Element, as: string) => {
        const name = `${el.tagName.toLowerCase()}.${(el.getAttribute("class") ?? "").trim()}`;
        return { name: `${name} "${(el.textContent ?? "").trim().slice(0, 30)}"`, as };
      };
      const answers = [...document.querySelectorAll(pointed)].map((el) => {
        const typed = el.matches(`input, select, textarea, ${picked}`);
        if (typed || el.matches(":disabled") || !el.checkVisibility()) return null;
        const all = [el, ...el.querySelectorAll("*")];
        return named(el, all.flatMap((e) => [...of(e), ...of(e, "::after")]).join());
      });
      const marks = [...document.querySelectorAll(picked)].map((el) => {
        const { backgroundColor, boxShadow } = getComputedStyle(el);
        return el.checkVisibility() ? named(el, `${backgroundColor} ${boxShadow}`) : null;
      });
      return { answers, marks };
    },
    [POINTED, PICKED] as const,
  );

export interface Hovered extends Seen {
  /** What does not answer the pointer. */
  still: string[];
  /** What is picked, and does not look it under the pointer. */
  lost: string[];
}

/**
 * The page with the pointer on everything at once, which Chromium can draw: what is hard to see
 * then, what does not answer the pointer, and what no longer looks picked.
 */
export async function hovered(page: Page): Promise<Hovered> {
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
  type Look = { name: string; as: string } | null;
  const which = (a: Look[], b: Look[], same: boolean) => [
    ...new Set(a.flatMap((x, i) => (x && (x.as === b[i]?.as) === same ? [x.name] : []))),
  ];
  return {
    faint: found.faint,
    counted: {
      pointer: before.answers.filter(Boolean).length,
      "picked under the pointer": before.marks.filter(Boolean).length,
    },
    still: which(before.answers, after.answers, true),
    lost: which(before.marks, after.marks, false),
  };
}
