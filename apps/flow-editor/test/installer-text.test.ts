import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
const nsis = conf.bundle.windows.nsis;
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

describe("the Start menu folder a person picks", () => {
  const define = (name: string) => hooks.match(new RegExp(`^!define ${name} "(.*)"$`, "m"))?.[1];

  it("is kept for this Windows user, under Tauri's own key of the product", () => {
    expect(nsis.installMode).toBe("currentUser");
    expect(nsis.startMenuFolder).toBe("Tamma");
    expect(define("MUI_STARTMENUPAGE_REGISTRY_ROOT")).toBe("HKCU");
    // Tauri's MANUPRODUCTKEY: Software\<publisher>\<product name>.
    expect(define("MUI_STARTMENUPAGE_REGISTRY_KEY")).toBe(
      `Software\\${conf.bundle.publisher}\\${conf.productName}`,
    );
    expect(define("MUI_STARTMENUPAGE_REGISTRY_VALUENAME")).toBe("Start Menu Folder");
  });

  it("is forgotten by an uninstall, and kept by an update", () => {
    const after = hooks.slice(hooks.indexOf("!macro NSIS_HOOK_POSTUNINSTALL"));
    const macro = after.slice(0, after.indexOf("!macroend"));
    // Only in the branch that is not an update, and the value MUI wrote, by its own names.
    expect(macro).toMatch(
      /If\} \$UpdateMode <> 1\n(?:.*\n)*?\s+DeleteRegValue HKCU "\$\{MUI_STARTMENUPAGE_Application_REGISTRY_KEY\}" "\$\{MUI_STARTMENUPAGE_Application_REGISTRY_VALUENAME\}"\n(?:.*\n)*?\s+\$\{EndIf\}/,
    );
  });

  it("removes the old Start menu shortcut when a reinstall or upgrade changes the folder", () => {
    const preIdx = hooks.indexOf("!macro NSIS_HOOK_PREINSTALL");
    expect(preIdx).toBeGreaterThanOrEqual(0);
    const pre = hooks.slice(preIdx, hooks.indexOf("!macroend", preIdx));
    expect(pre).toMatch(
      /ReadRegStr \$FE_PrevStartMenuFolder HKCU "\$\{MUI_STARTMENUPAGE_Application_REGISTRY_KEY\}" "\$\{MUI_STARTMENUPAGE_Application_REGISTRY_VALUENAME\}"/,
    );

    const postIdx = hooks.indexOf("!macro NSIS_HOOK_POSTINSTALL");
    expect(postIdx).toBeGreaterThanOrEqual(0);
    const post = hooks.slice(postIdx, hooks.indexOf("!macroend", postIdx));
    // Guard against empty/missing previous folder and unchanged folder.
    expect(post).toMatch(/\$FE_PrevStartMenuFolder != ""/);
    expect(post).toMatch(/\$FE_PrevStartMenuFolder != \$AppStartMenuFolder/);
    // Verify shortcut target before deleting, and only non-recursively RMDir the old folder.
    expect(post).toMatch(
      /!insertmacro IsShortcutTarget "\$SMPROGRAMS\\\$FE_PrevStartMenuFolder\\\$\{PRODUCTNAME\}\.lnk" "\$INSTDIR\\\$\{MAINBINARYNAME\}\.exe"/,
    );
    expect(post).toMatch(
      /!insertmacro UnpinShortcut "\$SMPROGRAMS\\\$FE_PrevStartMenuFolder\\\$\{PRODUCTNAME\}\.lnk"/,
    );
    expect(post).toMatch(/Delete "\$SMPROGRAMS\\\$FE_PrevStartMenuFolder\\\$\{PRODUCTNAME\}\.lnk"/);
    expect(post).toMatch(/RMDir "\$SMPROGRAMS\\\$FE_PrevStartMenuFolder"/);
    expect(post).not.toMatch(/RMDir\s+\/r/i);
  });

  it("is checked in CI for a reinstall that moves the Start menu folder", () => {
    const workflow = read("../../.github/workflows/installers.yml");
    expect(workflow).toContain("Moved tools");
    // Reading an Edit control owned by another process requires WM_GETTEXT (not GetWindowText).
    expect(workflow).toContain("WM_GETTEXT");
    expect(workflow).not.toContain("GetWindowText");
  });
});
