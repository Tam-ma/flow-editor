# The installers, as pictured

Real screenshots, taken by the `installers` workflow on GitHub's Windows and macOS runners
(`.github/scripts/installer-pictures.ps1` and `dmg-pictures.sh`, artifact `release-pictures-<system>`),
of the installers that PR #32 builds. None is a mock-up.

- Windows, NSIS, for one Windows user with no administrator, and every page in plain words of our
  own, none of NSIS's defaults. It draws its pages the same whatever the system's mode, so they are
  in `light-mode` only. The files go in faster than a picture is taken, so there is none of the
  pages while they do: [welcome](light-mode/release-windows-installer-welcome.png),
  [folder](light-mode/release-windows-installer-folder.png),
  [Start menu shortcut](light-mode/release-windows-installer-shortcuts.png),
  [done](light-mode/release-windows-installer-done.png),
  [finish, with the desktop shortcut](light-mode/release-windows-installer-finish.png);
  the uninstaller's [confirm, with the app data box](light-mode/release-windows-uninstaller-confirm.png)
  and [finish](light-mode/release-windows-uninstaller-finish.png).
- macOS, the DMG window, with the system in
  [light](light-mode/release-macos-dmg.png) and [dark](dark-mode/release-macos-dmg.png) mode.
- The app icon at every size, on a [light](light-mode/release-icon.png) and a
  [dark](dark-mode/release-icon.png) desktop (`scripts/installer-art.ts --sheet`).
