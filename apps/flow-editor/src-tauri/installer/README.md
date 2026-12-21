# The installers' pictures

- `windows/header.bmp` (150×57) and `windows/sidebar.bmp` (164×314): NSIS, 24-bit BMP. The header
  is at the top of every page between the first and the last; the sidebar is down the left of the
  first and the last pages, the installer's and the uninstaller's.
- `windows/hooks.nsh`: what the installer does besides Tauri's own (`installerHooks`), and the
  words of every page in place of NSIS's defaults, which are written for a program that changes
  the whole computer. This one installs for one Windows user, with no administrator. It also
  keeps the Start menu folder the person picks (HKCU `Software\Tamma\Tamma Flow Editor`,
  "Start Menu Folder"), so an update puts the shortcut back there and the uninstaller removes it
  from there; the uninstaller deletes the value too, unless it runs for an update.
- `windows/English.nsh`: Tauri's own words (the reinstall page, the uninstaller's box, its
  messages), in the same plain words (`customLanguageFiles`). `test/installer-text.test.ts` checks
  that every string Tauri reads is there, and that no default's words came back.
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
