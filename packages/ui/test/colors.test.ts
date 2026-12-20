import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TONES } from "../src/tones.ts";

const SRC = new URL("../src/", import.meta.url);
const css = readFileSync(new URL("colors.css", SRC), "utf8");

/** The colours of one mode, by name. */
const read = (selector: string) => {
  const from = css.indexOf(`${selector} {`);
  const block = css.slice(from, css.indexOf("\n}", from));
  return new Map([...block.matchAll(/^\s*--([\w-]+): (.+);$/gm)].map((m) => [m[1]!, m[2]!]));
};
const MODES = { light: read(":root"), dark: read(':root[data-theme="dark"]') };

type Rgb = [number, number, number];

/** A colour of the set as it is seen over another. */
function seen(value: string, under: Rgb = [1, 1, 1]): Rgb {
  if (value.startsWith("#"))
    return [1, 3, 5].map((i) => Number.parseInt(value.slice(i, i + 2), 16) / 255) as Rgb;
  const [r, g, b, a] = value.match(/[\d.]+/g)!.map(Number) as [number, number, number, number];
  return [r, g, b].map((v, i) => (v / 255) * a + under[i]! * (1 - a)) as Rgb;
}

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const light = (c: Rgb) => {
  const [r, g, b] = c.map(linear) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

/** What is read, each with all it is read on. */
const TEXT: [string[], string[]][] = [
  [
    ["text", "text-2", "muted", "faint"],
    ["panel", "raised", "bg", "field"],
  ],
  [["text", "text-2", "muted", "off"], ["sunken"]],
  [
    ["text", "muted"],
    ["hover", "open", "node", "graph", "paused-soft", "danger-soft"],
  ],
  [["text"], ["tab", "danger-strong", "warn-soft", "del", "add", "del-word", "add-word"]],
  [["text"], ["accent-soft", "ok-soft", "code", "selection", "bracket", "warn-strong"]],
  [["off"], ["panel"]],
  [["accent"], ["panel", "raised", "hover", "open", "ok-soft", "danger-soft", "ref-soft"]],
  [["accent-text"], ["panel", "open", "accent-soft"]],
  [["danger"], ["panel", "raised", "danger-soft", "accent-soft"]],
  [["danger-text"], ["panel", "danger-soft", "danger-strong"]],
  [["warn"], ["panel", "open", "warn-soft"]],
  [["warn-text"], ["panel", "warn-soft", "warn-strong"]],
  [["ok"], ["panel", "open"]],
  [["ok-text"], ["panel", "ok-soft", "ok-strong"]],
  [["sim-text"], ["sim-a", "sim-b"]],
  [["ref"], ["panel"]],
  [["on-fill"], ["accent-fill", "accent-fill-hover", "danger-fill", "ok-fill", "sim-fill", "mark"]],
  [["on-fill"], ["diff-fill-add", "diff-fill-change", "brand-a", "brand-b"]],
  [["on-warn"], ["warn-fill"]],
  [["on-ink"], ["ink"]],
  [
    ["side-text", "side-muted"],
    ["side", "side-2", "side-open"],
  ],
  [["side-warn"], ["side-warn-soft"]],
  [
    ["route-go", "route-stop", "route-again", "route-limit", "route-way", "route-lane"],
    ["graph", "node", "raised", "panel"],
  ],
  [["route-again"], ["ref-soft"]],
  [
    ["json-name", "json-string", "json-number", "json-atom", "json-null"],
    ["code", "code-line", "selection", "code-line over selection"],
  ],
  [["faint"], ["gutter"]],
  [["text-2"], ["code-line-gutter"]],
];
const KINDS = ["action", "branch", "parallel", "join", "call", "loop", "wait", "gate", "outcome"];
TEXT.push([KINDS.map((k) => `k-${k}`), ["node"]]);

/** What is no text, but says something. */
const SIGNS: [string[], string[]][] = [
  // The edge of what is selected in the JSON.
  [["accent"], ["code", "code-line", "selection", "code-line over selection"]],
  [["control"], ["panel", "raised", "field", "bg", "graph", "node", "sunken"]],
  [["control"], ["accent-soft", "warn-soft", "danger-soft", "ok-soft", "open"]],
  [["control-hover"], ["panel", "raised", "hover"]],
  [["accent-control"], ["panel"]],
  [["danger-control"], ["panel", "raised"]],
  [["focus"], ["panel", "raised", "bg", "field", "code", "node", "graph", "sunken"]],
  [["focus"], ["accent-soft", "warn-soft", "danger-soft", "ok-soft", "open", "hover"]],
  [
    ["accent", "danger", "warn-fill"],
    ["graph", "node", "panel", "open"],
  ],
  [
    ["warn", "route-same"],
    ["graph", "node", "paused-soft"],
  ],
  [["info"], ["panel"]],
  [["unsaved"], ["side", "side-2", "side-open"]],
  // The dot of the copy's state: the same words say it.
  [["side-ok", "side-warn", "side-muted"], ["side"]],
  [["side-control"], ["side", "side-2"]],
  [
    ["side-open-line", "side-focus", "side-drop"],
    ["side", "side-2"],
  ],
  [["side-focus"], ["side-open"]],
  [
    ["break", "break-off"],
    ["graph", "node", "paused-soft"],
  ],
  [
    ["mark", "ok-fill", "danger-fill", "accent-fill"],
    ["graph", "node"],
  ],
  [
    ["diff-fill-add", "diff-fill-change"],
    ["graph", "node"],
  ],
  [["thumb"], ["panel", "code", "bg"]],
  [["side-thumb"], ["side"]],
  [
    ["g-action", "g-branch", "g-parallel", "g-call", "g-loop"],
    ["side", "side-open", "glyph"],
  ],
  [
    ["g-wait", "g-gate", "g-outcome"],
    ["side", "side-open", "glyph"],
  ],
];

describe.each(Object.entries(MODES))("the colours of the %s mode", (_, colors) => {
  const of = (name: string) => {
    const v = colors.get(name);
    if (!v) throw new Error(`no colour ${name}`);
    return v;
  };
  const weak = (pairs: [string[], string[]][], need: number) =>
    pairs.flatMap(([fronts, backs]) =>
      backs.flatMap((back) => {
        // The line the cursor is in lies over the code, and over what is selected of it.
        const [top, below = "code"] = back.split(" over ") as [string, string?];
        const under = seen(of(top), seen(of(below)));
        return fronts.flatMap((front) => {
          const r = ratio(seen(of(front), under), under);
          return r < need ? [`${front} on ${back}: ${r.toFixed(2)}`] : [];
        });
      }),
    );

  it("can be read: 4.5:1 for text on all it is on", () => expect(weak(TEXT, 4.5)).toEqual([]));

  it("can be seen: 3:1 for edges, marks, routes and the focus", () =>
    expect(weak(SIGNS, 3)).toEqual([]));

  it("can be read on the kinds of step", () =>
    expect(
      weak(
        KINDS.map((k) => [["on-kind"], [`k-${k}`]]),
        4.5,
      ),
    ).toEqual([]));

  it("tells the routes apart, also for who sees fewer colours", () => {
    const names = [...Object.values(TONES).map((v) => v.slice(6, -1)), "route-lane"];
    const close: string[] = [];
    for (const [sight, see] of Object.entries(SIGHTS)) {
      const labs = names.map((n) => lab(see(seen(of(n)).map(linear) as Rgb)));
      for (let i = 0; i < names.length; i++)
        for (let j = 0; j < i; j++) {
          const d = Math.hypot(...labs[i]!.map((v, k) => v - labs[j]![k]!));
          if (d < 15) close.push(`${names[i]} and ${names[j]}, ${sight}: ${d.toFixed(1)}`);
        }
    }
    expect(close).toEqual([]);
  });
});

const by = (m: number[][]) => (c: Rgb) =>
  m.map((row) =>
    Math.min(
      1,
      Math.max(
        0,
        row.reduce((s, v, i) => s + v * c[i]!, 0),
      ),
    ),
  ) as Rgb;
/** Dichromacy in linear light (Machado, Oliveira and Fernandes 2009, severity 1). */
const SIGHTS: Record<string, (c: Rgb) => Rgb> = {
  "every colour": (c) => c,
  "no red": by([
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ]),
  "no green": by([
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ]),
  "no blue": by([
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ]),
};

/** CIE L*a*b* of linear light, where a distance is about how different two colours look. */
function lab([r, g, b]: Rgb): Rgb {
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
  const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

describe("the one set of colours", () => {
  const files = globSync("**/*.{css,ts,tsx}", { cwd: SRC }).filter((f) => f !== "colors.css");
  const text = (f: string) =>
    readFileSync(new URL(f, SRC), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

  it("has the same names in both modes, and nothing is asked of it that it has not", () => {
    expect([...MODES.dark.keys()]).toEqual([...MODES.light.keys()]);
    const own = new Set(
      files.flatMap((f) => [...text(f).matchAll(/--([\w-]+)"?\]?:/g)].map((m) => m[1])),
    );
    const asked = new Set(
      files.flatMap((f) => [...text(f).matchAll(/var\(--([\w-]+)/g)].map((m) => m[1]!)),
    );
    expect([...asked].filter((n) => !MODES.light.has(n) && !own.has(n))).toEqual([]);
    expect([...MODES.light.keys()].filter((n) => !asked.has(n))).toEqual([]);
  });

  it("is the only place with a colour in it", () => {
    const LITERAL =
      /#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/gi;
    const NAMED =
      /(?:color|background|border|outline|shadow|fill|stroke)[\w-]*["']?\s*[:=]\s*["'{]?[^;,}\n]*?\b(?:white|black|red|green|blue|orange|yellow|purple|gr[ae]y|silver|navy|teal)\b/gi;
    const found = files.flatMap((f) =>
      [...text(f).matchAll(LITERAL), ...text(f).matchAll(NAMED)].map((m) => `${f}: ${m[0]}`),
    );
    expect(found).toEqual([]);
  });
});
