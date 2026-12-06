; Storely POS — Windows installer (64-bit Windows 10 / 11).
;
; Built by build-windows.sh, which first assembles the app into STAGE:
;   STAGE\Storely POS.exe   launcher (launcher.nsi)
;   STAGE\runtime\node.exe  bundled Node.js
;   STAGE\app\              launcher scripts + loading screen
;   STAGE\backend\          API + Windows native modules
;   STAGE\frontend\         Next.js standalone web server
;
;   makensis -DVERSION=x.y.z -DSTAGE=... -DICON=... -DOUTFILE=... -DLICENSE=... installer.nsi
;
; Installs to C:\Program Files\Storely POS (needs admin once). Data lives in
; C:\ProgramData\Storely POS and is kept on upgrade and on uninstall.

Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"

!define APP "Storely POS"
!define EXE "Storely POS.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\StorelyPOS"
!define FW_RULE "Storely POS (web, port 1994)"

Name "${APP}"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\${APP}"
InstallDirRegKey HKLM "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
SetCompressorDictSize 64
BrandingText "${APP} ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APP}"
VIAddVersionKey "FileDescription" "${APP} installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "AGPL-3.0-only. Based on NodeDR POS."

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "This installs ${APP} ${VERSION} on this computer.$\r$\n$\r$\nThe POS runs on this PC and opens in its own window. Tablets and phones on the same Wi-Fi can use it too at http://<this-pc>:1994.$\r$\n$\r$\nYour shop data is kept in C:\ProgramData\Storely POS and is not removed by upgrades or uninstalling."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Open ${APP} now"
!define MUI_COMPONENTSPAGE_SMALLDESC

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "${LICENSE}"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "${APP} needs 64-bit Windows 10 or 11."
    Abort
  ${EndIf}
  SetRegView 64
FunctionEnd

Function un.onInit
  SetRegView 64
FunctionEnd

; Stop a running copy before replacing its files (upgrade / repair).
!macro StopRunning
  ${If} ${FileExists} "$INSTDIR\runtime\node.exe"
  ${AndIf} ${FileExists} "$INSTDIR\app\stop.js"
    DetailPrint "Stopping the running ${APP}..."
    nsExec::Exec '"$INSTDIR\runtime\node.exe" "$INSTDIR\app\stop.js"'
    Pop $0
    Sleep 1000
  ${EndIf}
!macroend

Section "${APP}" SecApp
  SectionIn RO
  SetShellVarContext all
  !insertmacro StopRunning

  ; Replace the program files wholesale so no file from an older version
  ; lingers. Shop data is not here (see ProgramData below).
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\backend"
  RMDir /r "$INSTDIR\frontend"
  RMDir /r "$INSTDIR\runtime"

  SetOutPath "$INSTDIR"
  File /r "${STAGE}\*.*"

  ; Shared data folder: every Windows user on this PC can run the POS.
  CreateDirectory "$APPDATA\${APP}"
  nsExec::Exec 'icacls "$APPDATA\${APP}" /grant *S-1-5-32-545:(OI)(CI)M /T /Q'
  Pop $0

  CreateDirectory "$SMPROGRAMS\${APP}"
  CreateShortcut "$SMPROGRAMS\${APP}\${APP}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
  CreateShortcut "$SMPROGRAMS\${APP}\Stop ${APP}.lnk" "$INSTDIR\${EXE}" "--stop" "$INSTDIR\${EXE}" 0
  CreateShortcut "$SMPROGRAMS\${APP}\${APP} data folder.lnk" "$APPDATA\${APP}"
  CreateShortcut "$SMPROGRAMS\${APP}\Uninstall ${APP}.lnk" "$INSTDIR\Uninstall.exe"

  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${APP}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "Storely POS"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKLM "${UNINST_KEY}" "URLInfoAbout" "https://github.com/nileshakmeemana/nodedr-pos"
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
SectionEnd

Section "Desktop shortcut" SecDesktop
  SetShellVarContext all
  CreateShortcut "$DESKTOP\${APP}.lnk" "$INSTDIR\${EXE}" "" "$INSTDIR\${EXE}" 0
SectionEnd

Section "Start with Windows" SecStartup
  SetShellVarContext all
  ; Starts the servers (no window) when anyone signs in, so tablets can
  ; connect before the till's window is opened.
  CreateShortcut "$SMSTARTUP\${APP}.lnk" "$INSTDIR\${EXE}" "--background" "$INSTDIR\${EXE}" 0
SectionEnd

Section "Allow tablets and phones on the shop network" SecFirewall
  ; Private/domain networks only: a till on public Wi-Fi stays closed.
  nsExec::Exec 'netsh advfirewall firewall delete rule name="${FW_RULE}"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="${FW_RULE}" dir=in action=allow protocol=TCP localport=1994 profile=private,domain'
  Pop $0
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecApp} "The POS app, its bundled runtime and the launcher."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} "Put a ${APP} icon on the desktop."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecStartup} "Start the POS in the background when Windows starts, so other devices can connect straight away."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecFirewall} "Open port 1994 on private networks so tablets and phones in the shop can use the POS."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  SetShellVarContext all
  !insertmacro StopRunning

  nsExec::Exec 'netsh advfirewall firewall delete rule name="${FW_RULE}"'
  Pop $0

  Delete "$DESKTOP\${APP}.lnk"
  Delete "$SMSTARTUP\${APP}.lnk"
  RMDir /r "$SMPROGRAMS\${APP}"

  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\backend"
  RMDir /r "$INSTDIR\frontend"
  RMDir /r "$INSTDIR\runtime"
  Delete "$INSTDIR\${EXE}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  DeleteRegKey HKLM "${UNINST_KEY}"
  ; Shop data in C:\ProgramData\Storely POS is deliberately kept.
SectionEnd
