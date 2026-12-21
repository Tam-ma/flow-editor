; NSIS installer hooks of the flow editor (`bundle.windows.nsis.installerHooks`), after Tamma
; Desktop's (its windows/installer-hooks.nsh).
;
; Tauri's own installer already closes the editor before it installs or uninstalls, and the
; editor stops the runs it started when it closes (a job object). The uninstaller removes the
; files, the shortcuts and the entry in Installed apps, and, when "Delete the application data"
; is ticked, the settings and the runs' notes (%APPDATA% and %LOCALAPPDATA% under the bundle
; identifier). What is left to do here is Windows' cache of the icon.
;
; Windows caches a program's icon by its path. An update replaces the exe in place, and the
; in-app updater runs this installer with /UPDATE, which does not make the shortcuts again: the
; Start menu, the desktop shortcut, taskbar pins and Explorer would keep the icon of the first
; install. So after each install the shell is told the exe changed, and asked to drop the icons
; it cached. Paths go to System::Call on the stack, never inside its format string.

; The words of every page, in place of NSIS's defaults, which are written for a program that
; changes the whole computer. This one installs for one Windows user and needs no administrator. MUI reads each of these when it
; makes its language strings, and keeps a value that is defined already; this file is included
; before it does. Tauri's own words (the reinstall page, "Delete the application data", the
; messages) are in English.nsh (`customLanguageFiles`).

; Welcome
!define MUI_TEXT_WELCOME_INFO_TITLE "Install $(^NameDA)"
!define MUI_TEXT_WELCOME_INFO_TEXT "This installs $(^NameDA) for your Windows user only. It doesn't need administrator rights.$\r$\n$\r$\nClick Next to continue."
; The folder
!define MUI_TEXT_DIRECTORY_TITLE "Choose a folder"
!define MUI_TEXT_DIRECTORY_SUBTITLE "Where $(^NameDA) goes."
!define MUI_DIRECTORYPAGE_TEXT_TOP "$(^NameDA) goes in this folder, in your own user's files. To use another folder, click Browse. Pick one your Windows user can write to: this installer asks for no administrator rights.$\r$\n$\r$\nClick Next to continue."
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "Folder"
; The Start menu
!define MUI_TEXT_STARTMENU_TITLE "Start menu shortcut"
!define MUI_TEXT_STARTMENU_SUBTITLE "Where the shortcut to $(^NameDA) goes in the Start menu."
!define MUI_INNERTEXT_STARTMENU_TOP "The shortcut goes in this Start menu folder. Pick another, or type a new name. The desktop shortcut is a choice on the last page."
!define MUI_INNERTEXT_STARTMENU_CHECKBOX "No Start menu shortcut"
; The folder the person picks is kept for this Windows user, where Tauri keeps the install
; folder (its MANUPRODUCTKEY, Software\<publisher>\<product name>, spelled out: this file comes
; before Tauri defines it). MUI writes it when it makes the shortcut and reads it back for the
; uninstaller, for the page's next showing, and for an update, which skips the page: the
; shortcut stays where the person put it, and the uninstaller finds it there. The uninstaller
; deletes the value below, unless it is part of an update.
!define MUI_STARTMENUPAGE_REGISTRY_ROOT "HKCU"
!define MUI_STARTMENUPAGE_REGISTRY_KEY "Software\Tamma\Tamma Flow Editor"
!define MUI_STARTMENUPAGE_REGISTRY_VALUENAME "Start Menu Folder"
; Installing
!define MUI_TEXT_INSTALLING_TITLE "Installing"
!define MUI_TEXT_INSTALLING_SUBTITLE "Putting $(^NameDA) in place for your Windows user."
!define MUI_TEXT_FINISH_TITLE "Installed"
!define MUI_TEXT_FINISH_SUBTITLE "$(^NameDA) is installed. Click Next."
!define MUI_TEXT_ABORT_TITLE "Not installed"
!define MUI_TEXT_ABORT_SUBTITLE "$(^NameDA) was not installed. Show details says what went wrong."
; The last page
!define MUI_TEXT_FINISH_INFO_TITLE "$(^NameDA) is installed"
!define MUI_TEXT_FINISH_INFO_TEXT "It is installed for your Windows user, and it updates itself when a new version is out.$\r$\n$\r$\nClick Finish to close this window."
!define MUI_TEXT_FINISH_RUN "&Open $(^NameDA) now"
!define MUI_TEXT_ABORTWARNING "Stop installing $(^Name)?"
; Uninstalling
!define MUI_UNTEXT_CONFIRM_TITLE "Uninstall $(^NameDA)"
!define MUI_UNTEXT_CONFIRM_SUBTITLE "Remove $(^NameDA) from your Windows user."
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(^NameDA) is removed from this folder. Ticking the box below also deletes its settings, its run notes and its copy of the flows: changes you haven't published are lost."
!define MUI_UNCONFIRMPAGE_TEXT_LOCATION "Folder:"
!define MUI_UNTEXT_UNINSTALLING_TITLE "Uninstalling"
!define MUI_UNTEXT_UNINSTALLING_SUBTITLE "Removing $(^NameDA)."
!define MUI_UNTEXT_FINISH_TITLE "Uninstalled"
!define MUI_UNTEXT_FINISH_SUBTITLE "$(^NameDA) is removed. Click Close."
!define MUI_UNTEXT_ABORT_TITLE "Not uninstalled"
!define MUI_UNTEXT_ABORT_SUBTITLE "$(^NameDA) was not removed. Show details says what went wrong."
!define MUI_UNTEXT_ABORTWARNING "Stop uninstalling $(^Name)?"

!define FE_SHCNE_UPDATEITEM 0x00002000
!define FE_SHCNE_ASSOCCHANGED 0x08000000
!define FE_SHCNF_IDLIST 0x0000
!define FE_SHCNF_PATHW 0x0005

Var FE_PrevStartMenuFolder
Var FE_PrevInstallDir
Var FE_PrevStartMenuPrefix
Var FE_StartMenuPrefix
Var FE_OldShortcutMatches

!macro FE_NOTIFY_UPDATED path
  Push "${path}"
  System::Call 'Shell32::SHChangeNotify(i ${FE_SHCNE_UPDATEITEM}, i ${FE_SHCNF_PATHW}, w s, p 0)'
!macroend

; Before MUI overwrites the saved Start menu folder in HKCU, read the previous folder (and
; previous install directory, in case the install folder also changed) so POSTINSTALL can clean
; up an old shortcut if the person picked a different Start menu folder or turned it off.
!macro NSIS_HOOK_PREINSTALL
  StrCpy $FE_PrevStartMenuFolder ""
  StrCpy $FE_PrevInstallDir ""
  !if "${STARTMENUFOLDER}" != ""
    ClearErrors
    ReadRegStr $FE_PrevStartMenuFolder HKCU "${MUI_STARTMENUPAGE_Application_REGISTRY_KEY}" "${MUI_STARTMENUPAGE_Application_REGISTRY_VALUENAME}"
    ${If} ${Errors}
      StrCpy $FE_PrevStartMenuFolder ""
    ${EndIf}
    ClearErrors
    ReadRegStr $FE_PrevInstallDir SHCTX "${UNINSTKEY}" "UninstallString"
    ${If} ${Errors}
      StrCpy $FE_PrevInstallDir ""
    ${ElseIf} $FE_PrevInstallDir != ""
      StrCpy $FE_PrevInstallDir $FE_PrevInstallDir -1 1
      ${GetParent} $FE_PrevInstallDir $FE_PrevInstallDir
    ${EndIf}
    ClearErrors
  !endif
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !if "${STARTMENUFOLDER}" != ""
    StrCpy $FE_StartMenuPrefix $AppStartMenuFolder 1
    ${If} $FE_PrevStartMenuFolder != ""
      StrCpy $FE_PrevStartMenuPrefix $FE_PrevStartMenuFolder 1
      ${If} $FE_PrevStartMenuPrefix != ">"
      ${AndIf} $FE_PrevStartMenuFolder != $AppStartMenuFolder
        !insertmacro IsShortcutTarget "$SMPROGRAMS\$FE_PrevStartMenuFolder\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
        Pop $FE_OldShortcutMatches
        ${If} $FE_OldShortcutMatches <> 1
        ${AndIf} $FE_PrevInstallDir != ""
        ${AndIf} $FE_PrevInstallDir != $INSTDIR
          !insertmacro IsShortcutTarget "$SMPROGRAMS\$FE_PrevStartMenuFolder\${PRODUCTNAME}.lnk" "$FE_PrevInstallDir\${MAINBINARYNAME}.exe"
          Pop $FE_OldShortcutMatches
        ${EndIf}
        ${If} $FE_OldShortcutMatches = 1
          !insertmacro UnpinShortcut "$SMPROGRAMS\$FE_PrevStartMenuFolder\${PRODUCTNAME}.lnk"
          Delete "$SMPROGRAMS\$FE_PrevStartMenuFolder\${PRODUCTNAME}.lnk"
          RMDir "$SMPROGRAMS\$FE_PrevStartMenuFolder"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ; If the person ticked "No Start menu shortcut", MUI skipped writing HKCU; drop any stale value.
    ${If} $FE_StartMenuPrefix == ">"
      DeleteRegValue HKCU "${MUI_STARTMENUPAGE_Application_REGISTRY_KEY}" "${MUI_STARTMENUPAGE_Application_REGISTRY_VALUENAME}"
    ${EndIf}
  !endif

  DetailPrint "Refreshing the editor's icon in Windows..."
  !insertmacro FE_NOTIFY_UPDATED "$INSTDIR\${MAINBINARYNAME}.exe"
  !if "${STARTMENUFOLDER}" != ""
    ${If} $AppStartMenuFolder != ""
    ${AndIf} $FE_StartMenuPrefix != ">"
      !insertmacro FE_NOTIFY_UPDATED "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    ${EndIf}
  !endif
  !insertmacro FE_NOTIFY_UPDATED "$DESKTOP\${PRODUCTNAME}.lnk"
  System::Call 'Shell32::SHChangeNotify(i ${FE_SHCNE_ASSOCCHANGED}, i ${FE_SHCNF_IDLIST}, p 0, p 0)'
!macroend

; After an uninstall that is not part of an update: the Start menu folder that was kept goes, and
; the install folder goes when nothing is left in it. Tauri's own RMDir runs before the shortcuts are removed, while Windows may still hold the
; folder open.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    RMDir "$INSTDIR"
    DeleteRegValue HKCU "${MUI_STARTMENUPAGE_Application_REGISTRY_KEY}" "${MUI_STARTMENUPAGE_Application_REGISTRY_VALUENAME}"
    DeleteRegKey /ifempty HKCU "${MUI_STARTMENUPAGE_Application_REGISTRY_KEY}"
    DeleteRegKey /ifempty HKCU "Software\Tamma"
  ${EndIf}
!macroend
