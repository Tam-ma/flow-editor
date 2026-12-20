# The installers' pictures

- `windows/header.bmp` (150×57) and `windows/sidebar.bmp` (164×314): NSIS, 24-bit BMP. The header
  is at the top of every page between the first and the last; the sidebar is down the left of the
  first and the last pages, the installer's and the uninstaller's.
- `windows/hooks.nsh`: what the installer does besides Tauri's own (`installerHooks`).
- `macos/background.png` (660×400): the DMG window (660×428 with its title bar), with the app at (180, 190) and Applications at
  (480, 190), as `tauri.conf.json` places them. Their names are on the band, in a colour both
  black and white can be read on: Finder writes them in black over a picture, in dark mode too.

They, and the app icon's sources in `../icons/source`, are drawn by
`apps/flow-editor/scripts/installer-art.ts` and never edited by hand. To change one, change the
SVG there, then, from `apps/flow-editor`:

```sh
node scripts/installer-art.ts
pnpm exec tauri icon src-tauri/icons/source/icon-windows.png -o /tmp/icons-windows   # ico and PNGs
pnpm exec tauri icon src-tauri/icons/source/icon-macos.png -o /tmp/icons-macos       # icns
cp /tmp/icons-windows/{icon.ico,32x32.png,128x128.png,128x128@2x.png,icon.png} src-tauri/icons/
cp /tmp/icons-macos/icon.icns src-tauri/icons/
node scripts/installer-art.ts --sheet   # the icon on a light and a dark desktop, in docs/screenshots
```

The `installers` workflow takes real pictures of the installer's pages and of the DMG window on
each run (artifact `release-pictures-<system>`).
