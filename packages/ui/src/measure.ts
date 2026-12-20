// The width of text as the page draws it, for working out which words fit before they are drawn.

let context: CanvasRenderingContext2D | null | undefined;
let family = "sans-serif";
const known = new Map<string, number>();

function canvas(): CanvasRenderingContext2D | null {
  if (context !== undefined) return context;
  context =
    typeof document === "undefined" || typeof CanvasRenderingContext2D === "undefined"
      ? null
      : document.createElement("canvas").getContext("2d");
  if (context) family = getComputedStyle(document.body).fontFamily || family;
  return context;
}

/** Where there is no page to measure in (tests), a guess on the wide side. */
const guess = (c: string) =>
  /[MW@%&]|[^\u0020-\u024f]/.test(c)
    ? 1
    : /[A-Z]/.test(c)
      ? 0.75
      : /[ .,:;'|!il]/.test(c)
        ? 0.35
        : 0.57;

/** The width in pixels of `text` in the window's font at `size` pixels, in the labels' weight. */
export function textWidth(text: string, size: number): number {
  const c = canvas();
  if (!c) return [...text].reduce((w, ch) => w + guess(ch), 0) * size;
  const font = `600 ${size.toFixed(2)}px ${family}`;
  const key = `${font}\n${text}`;
  let w = known.get(key);
  if (w === undefined) {
    if (known.size > 5000) known.clear();
    c.font = font;
    w = c.measureText(text).width;
    known.set(key, w);
  }
  return w;
}

/** `text`, or as much of its start as fits in `width` pixels with a "…". */
export function cutTo(text: string, width: number, size: number): string {
  if (textWidth(text, size) <= width) return text;
  const chars = [...text];
  let [lo, hi] = [1, chars.length - 1];
  const cut = (n: number) => `${chars.slice(0, n).join("").trimEnd()}…`;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (textWidth(cut(mid), size) <= width) lo = mid;
    else hi = mid - 1;
  }
  return cut(lo);
}
