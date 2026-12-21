import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const nsis = JSON.parse(read("src-tauri/tauri.conf.json")).bundle.windows.nsis;
const hooks = read("src-tauri/installer/windows/hooks.nsh");
const english = read("src-tauri/installer/windows/English.nsh");

/** The strings the NSIS installer of @tauri-apps/cli 2.13.1 reads from its English.nsh. */
const TAURI_STRINGS = [
  "addOrReinstall",
  "alreadyInstalled",
  "alreadyInstalledLong",
  "appRunning",
  "noPermissionToCloseApp",
  "appRunningOkKill",
  "chooseMaintenanceOption",
  "chooseHowToInstall",
  "createDesktop",
  "dontUninstall",
  "dontUninstallDowngrade",
  "failedToKillApp",
  "installingWebview2",
  "newerVersionInstalled",
  "older",
  "olderOrUnknownVersionInstalled",
  "silentDowngrades",
  "unableToUninstall",
  "uninstallApp",
  "uninstallBeforeInstalling",
  "unknown",
  "webview2AbortError",
  "webview2DownloadError",
  "webview2DownloadSuccess",
  "webview2Downloading",
  "webview2InstallError",
  "webview2InstallSuccess",
  "deleteAppData",
];

const strings = new Map(
  [...english.matchAll(/^LangString (\w+) \$\{LANG_ENGLISH\} "(.*)"$/gm)].map((m) => [m[1], m[2]]),
);

describe("the Windows installer's words", () => {
  it("are ours, for the CLI they were written against", () => {
    expect(JSON.parse(read("package.json")).devDependencies["@tauri-apps/cli"]).toBe("2.13.1");
    expect(nsis.customLanguageFiles).toEqual({ English: "installer/windows/English.nsh" });
    expect(nsis.installerHooks).toBe("installer/windows/hooks.nsh");
    expect(nsis.uninstallerIcon).toBe(nsis.installerIcon);
  });

  it("set every string Tauri reads, none empty, and no template's placeholder", () => {
    expect([...strings.keys()].sort()).toEqual([...TAURI_STRINGS].sort());
    for (const [name, text] of strings) expect(text, name).not.toBe("");
    expect(english).not.toContain("{{");
  });

  it("say nothing of other programs, system files, rebooting or every user", () => {
    const all = `${hooks}\n${english}`;
    for (const stale of [
      /close all other applications/i,
      /system files/i,
      /reboot/i,
      /all users/i,
      /Please wait/i,
    ])
      expect(all).not.toMatch(stale);
  });

  it("welcome with the words agreed on, and warn before unpublished changes are deleted", () => {
    expect(hooks).toContain(
      '"This installs $(^NameDA) for your Windows user only. It doesn\'t need administrator rights.$\\r$\\n$\\r$\\nClick Next to continue."',
    );
    expect(hooks).toMatch(
      /MUI_UNCONFIRMPAGE_TEXT_TOP ".*changes you haven't published are lost\."/,
    );
    expect(strings.get("deleteAppData")).toMatch(/copy of the flows/);
  });
});
