/**
 * Draws the app icon and the installers' pictures from the SVG below, with Playwright's Chromium,
 * so that each can be made again and none is hand-edited:
 *
 * - `src-tauri/icons/source/icon-macos.png` and `icon-windows.png` (1024 px), from which
 *   `tauri icon` makes the icns, the ico and the PNGs (see `pnpm installer-art`);
 * - `src-tauri/installer/windows/header.bmp` (150×57) and `sidebar.bmp` (164×314), 24-bit, for
 *   NSIS;
 * - `src-tauri/installer/macos/background.png` (660×400), the DMG window's background.
 *
 * Run from apps/flow-editor: `node scripts/installer-art.ts`. With `--sheet`, it draws instead the
 * icons that `tauri icon` made, at every size, on a light and a dark desktop
 * (`docs/screenshots/{light,dark}-mode/release-icon.png`), to see them as people will.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "@playwright/test";

const TAURI = fileURLToPath(new URL("../src-tauri/", import.meta.url));

/** The brand's two colours, as `--brand-a` and `--brand-b` in the app. */
const A = "#4567ee";
const B = "#7c4dff";

/** Three steps and two routes: the editor's mark, white on the tile, in a 100×100 box. */
const GLYPH = `
  <g fill="#fff">
    <rect x="34" y="18" width="32" height="20" rx="5"/>
    <rect x="12" y="62" width="32" height="20" rx="5"/>
    <rect x="56" y="62" width="32" height="20" rx="5"/>
  </g>
  <g stroke="#fff" stroke-width="5" stroke-linecap="round" fill="none">
    <path d="M45 37 L31 63"/><path d="M55 37 L69 63"/>
  </g>`;

/**
 * The tile with the mark. Its edge is drawn twice, a light rim inside and a dark one outside, so
 * that it stands out on a light desktop and on a dark one alike.
 */
function tile(size: number, inset: number, radius: number, shadow: boolean) {
  const s = size - 2 * inset;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <title>Tamma Flow Editor</title>
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${A}"/><stop offset="1" stop-color="${B}"/>
    </linearGradient>
    <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="0.45"/>
      <stop offset="0.5" stop-color="#fff" stop-opacity="0.08"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0.18"/>
    </linearGradient>
    <filter id="sh" x="-20%" y="-20%" width="140%" height="150%">
      <feDropShadow dx="0" dy="${size * 0.012}" stdDeviation="${size * 0.014}" flood-color="#0c1018" flood-opacity="0.35"/>
    </filter>
  </defs>
  <g ${shadow ? 'filter="url(#sh)"' : ""}>
    <rect x="${inset}" y="${inset}" width="${s}" height="${s}" rx="${radius}" fill="url(#g)"/>
  </g>
  <rect x="${inset + size * 0.004}" y="${inset + size * 0.004}" width="${s - size * 0.008}" height="${s - size * 0.008}" rx="${radius - size * 0.004}" fill="none" stroke="url(#rim)" stroke-width="${size * 0.008}"/>
  <rect x="${inset}" y="${inset}" width="${s}" height="${s}" rx="${radius}" fill="none" stroke="#1d2533" stroke-opacity="0.35" stroke-width="${size * 0.003}"/>
  <svg x="${inset + s * 0.12}" y="${inset + s * 0.12}" width="${s * 0.76}" height="${s * 0.76}" viewBox="0 0 100 100"><title>Steps and routes</title>${GLYPH}</svg>
</svg>`;
}

/** macOS: the 824 px tile of Apple's grid on 1024, with its shadow. */
const ICON_MACOS = tile(1024, 100, 185, true);
/** Windows: nearly the whole square, as Windows draws icons with no room of their own. */
const ICON_WINDOWS = tile(1024, 24, 200, false);

const FONT = `-apple-system, "Segoe UI", "Inter", "Helvetica Neue", Arial, sans-serif`;

/** NSIS: at the top left of the pages between the first and the last, on white. */
const HEADER = `<svg xmlns="http://www.w3.org/2000/svg" width="150" height="57" viewBox="0 0 150 57">
  <rect width="150" height="57" fill="#fff"/>
  <svg x="10" y="10" width="37" height="37" viewBox="0 0 1024 1024">${inner(ICON_WINDOWS)}</svg>
  <text x="56" y="26" font-family='${FONT}' font-size="13" font-weight="700" fill="#182030">Tamma</text>
  <text x="56" y="42" font-family='${FONT}' font-size="11" fill="#36425a">Flow Editor</text>
</svg>`;

/** NSIS: down the left of the first and the last page, and of the uninstaller's. */
const SIDEBAR = `<svg xmlns="http://www.w3.org/2000/svg" width="164" height="314" viewBox="0 0 164 314">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0" stop-color="${A}"/><stop offset="1" stop-color="${B}"/>
    </linearGradient>
    <pattern id="dots" width="14" height="14" patternUnits="userSpaceOnUse">
      <circle cx="7" cy="7" r="1" fill="#fff" fill-opacity="0.18"/>
    </pattern>
  </defs>
  <rect width="164" height="314" fill="url(#bg)"/>
  <rect width="164" height="314" fill="url(#dots)"/>
  <svg x="32" y="62" width="100" height="100" viewBox="0 0 100 100">${GLYPH}</svg>
  <text x="82" y="214" text-anchor="middle" font-family='${FONT}' font-size="19" font-weight="700" fill="#fff">Tamma</text>
  <text x="82" y="236" text-anchor="middle" font-family='${FONT}' font-size="14" fill="#fff">Flow Editor</text>
  <text x="82" y="292" text-anchor="middle" font-family='${FONT}' font-size="9" fill="#fff" fill-opacity="0.85">Edit and test every Tamma flow</text>
</svg>`;

/**
 * The DMG window: the app at (180, 190) and Applications at (480, 190), as tauri.conf.json places
 * them. Their names are on the band, below the icons, in a colour both black and white can be
 * read on: Finder writes them in black over a picture, and may in white in dark mode.
 */
const DMG = `<svg xmlns="http://www.w3.org/2000/svg" width="660" height="400" viewBox="0 0 660 400">
  <defs>
    <linearGradient id="band" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#5a74e6"/><stop offset="1" stop-color="#7a62e8"/>
    </linearGradient>
    <pattern id="grid" width="20" height="20" patternUnits="userSpaceOnUse">
      <circle cx="10" cy="10" r="1" fill="#cfd6e2"/>
    </pattern>
  </defs>
  <rect width="660" height="400" fill="#f3f5f8"/>
  <rect width="660" height="400" fill="url(#grid)"/>
  <text x="330" y="46" text-anchor="middle" font-family='${FONT}' font-size="20" font-weight="700" fill="#182030">Tamma Flow Editor</text>
  <text x="330" y="72" text-anchor="middle" font-family='${FONT}' font-size="13" fill="#36425a">Drag the editor onto Applications to install it.</text>
  <rect x="0" y="94" width="660" height="216" fill="url(#band)"/>
  <g stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none">
    <path d="M268 190 H 380"/><path d="M366 174 L 386 190 L 366 206"/>
  </g>
  <text x="330" y="336" text-anchor="middle" font-family='${FONT}' font-size="12" fill="#36425a">It is not signed by Apple. The first time, macOS says it could not verify it:</text>
  <text x="330" y="354" text-anchor="middle" font-family='${FONT}' font-size="12" fill="#36425a">choose Done, then Open Anyway in System Settings › Privacy &amp; Security.</text>
  <text x="330" y="382" text-anchor="middle" font-family='${FONT}' font-size="11" fill="#5a6577">Updates install by themselves, without the warning.</text>
</svg>`;

/** The inside of an SVG document, to nest it. */
function inner(svg: string) {
  return svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>"));
}

async function draw(page: Page, svg: string, width: number, height: number, scale = 1) {
  await page.setViewportSize({ width, height });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg.replace("<svg ", `<svg style="display:block;width:${width}px;height:${height}px" `)}</body></html>`,
  );
  return page.screenshot({ omitBackground: true, scale: scale === 1 ? "css" : "device" });
}

/** The pixels of what is drawn, as RGBA rows from the top. */
async function pixels(page: Page, svg: string, width: number, height: number) {
  const png = await draw(page, svg, width, height);
  const data = await page.evaluate(
    async ({ b64, w, h }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0);
      return Array.from(ctx.getImageData(0, 0, w, h).data);
    },
    { b64: png.toString("base64"), w: width, h: height },
  );
  return Uint8Array.from(data);
}

/** A 24-bit BMP, as NSIS wants: rows from the bottom, BGR, each padded to 4 bytes. */
export function bmp(rgba: Uint8Array, width: number, height: number): Buffer {
  const row = Math.ceil((width * 3) / 4) * 4;
  const size = 54 + row * height;
  const out = Buffer.alloc(size);
  out.write("BM", 0, "ascii");
  out.writeUInt32LE(size, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(row * height, 34);
  out.writeInt32LE(2835, 38);
  out.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const to = 54 + (height - 1 - y) * row;
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      out[to + x * 3] = rgba[from + 2]!;
      out[to + x * 3 + 1] = rgba[from + 1]!;
      out[to + x * 3 + 2] = rgba[from]!;
    }
  }
  return out;
}

function write(path: string, data: Buffer) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  console.log(`wrote ${path}`);
}

const DOCS = fileURLToPath(new URL("../../../docs/screenshots/", import.meta.url));

/** The icons as made, on a desktop of each mode, from 16 px to 256 px. */
async function sheet() {
  const png = (name: string) =>
    `data:image/png;base64,${readFileSync(`${TAURI}icons/${name}`).toString("base64")}`;
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const browser = await chromium.launch();
  try {
    for (const [mode, bg, text, bar] of [
      ["light", "#eef1f6", "#182030", "#ffffff"],
      ["dark", "#14181f", "#e5e9f0", "#202631"],
    ] as const) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const row = (src: string, label: string) => `
        <div class="row"><div class="label">${label}</div>${sizes
          .map(
            (n) =>
              `<figure><img src="${src}" width="${n}" height="${n}"><figcaption>${n}</figcaption></figure>`,
          )
          .join("")}</div>`;
      await page.setContent(`<html><body>
        <style>
          body{margin:0;background:${bg};color:${text};font:14px ${FONT}}
          .row{display:flex;align-items:flex-end;gap:36px;padding:28px 48px}
          .label{width:150px;align-self:center;font-weight:600}
          figure{margin:0;display:grid;justify-items:center;gap:8px}
          figcaption{font-size:12px;opacity:.75}
          .bar{display:flex;gap:18px;align-items:center;margin:28px 48px;padding:10px 18px;background:${bar};border-radius:14px;width:max-content}
          img{image-rendering:auto}
        </style>
        <h1 style="margin:0;padding:40px 48px 8px;font-size:22px">The app icon, ${mode} desktop</h1>
        ${row(png("source/icon-macos.png"), "macOS (icns)")}
        ${row(png("icon.png"), "Windows (ico, PNGs)")}
        <div class="bar">${[png("32x32.png"), png("source/icon-macos.png"), png("icon.png")]
          .map((src) => `<img src="${src}" width="40" height="40">`)
          .join("")}<span>in a dock or a taskbar</span></div>
      </body></html>`);
      write(`${DOCS}${mode}-mode/release-icon.png`, await page.screenshot());
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

async function main() {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    write(`${TAURI}icons/source/icon-macos.png`, await draw(page, ICON_MACOS, 1024, 1024));
    write(`${TAURI}icons/source/icon-windows.png`, await draw(page, ICON_WINDOWS, 1024, 1024));
    write(`${TAURI}icons/source/icon-macos.svg`, Buffer.from(ICON_MACOS));
    write(`${TAURI}icons/source/icon-windows.svg`, Buffer.from(ICON_WINDOWS));
    write(
      `${TAURI}installer/windows/header.bmp`,
      bmp(await pixels(page, HEADER, 150, 57), 150, 57),
    );
    write(
      `${TAURI}installer/windows/sidebar.bmp`,
      bmp(await pixels(page, SIDEBAR, 164, 314), 164, 314),
    );
    const dmg = await browser.newPage({ deviceScaleFactor: 1 });
    write(`${TAURI}installer/macos/background.png`, await draw(dmg, DMG, 660, 400));
  } finally {
    await browser.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--sheet")) await sheet();
  else await main();
}
