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

!define FE_SHCNE_UPDATEITEM 0x00002000
!define FE_SHCNE_ASSOCCHANGED 0x08000000
!define FE_SHCNF_IDLIST 0x0000
!define FE_SHCNF_PATHW 0x0005

!macro FE_NOTIFY_UPDATED path
  Push "${path}"
  System::Call 'Shell32::SHChangeNotify(i ${FE_SHCNE_UPDATEITEM}, i ${FE_SHCNF_PATHW}, w s, p 0)'
!macroend

!macro NSIS_HOOK_POSTINSTALL
  DetailPrint "Refreshing the editor's icon in Windows..."
  !insertmacro FE_NOTIFY_UPDATED "$INSTDIR\${MAINBINARYNAME}.exe"
  !if "${STARTMENUFOLDER}" != ""
    ${If} $AppStartMenuFolder != ""
      !insertmacro FE_NOTIFY_UPDATED "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    ${EndIf}
  !endif
  !insertmacro FE_NOTIFY_UPDATED "$DESKTOP\${PRODUCTNAME}.lnk"
  System::Call 'Shell32::SHChangeNotify(i ${FE_SHCNE_ASSOCCHANGED}, i ${FE_SHCNF_IDLIST}, p 0, p 0)'
!macroend

; After an uninstall that is not part of an update: the install folder goes when nothing is left
; in it. Tauri's own RMDir runs before the shortcuts are removed, while Windows may still hold the
; folder open.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    RMDir "$INSTDIR"
  ${EndIf}
!macroend
