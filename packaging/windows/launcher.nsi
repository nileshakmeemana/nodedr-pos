; Storely POS.exe — the app's double-click launcher.
;
; A silent NSIS program: no window of its own. It runs app\start.js with the
; bundled node.exe, hidden (nsExec), passing its command-line through:
;   "Storely POS.exe"               open the POS (starting the servers if needed)
;   "Storely POS.exe" --background  start the servers only (Windows sign-in)
;   "Storely POS.exe" --stop        stop the servers
;
; Built by build-windows.sh:  makensis -DVERSION=x.y.z -DICON=... -DOUTFILE=... launcher.nsi

Unicode true
!include "FileFunc.nsh"

Name "Storely POS"
OutFile "${OUTFILE}"
Icon "${ICON}"
SilentInstall silent
RequestExecutionLevel user
ShowInstDetails nevershow

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Storely POS"
VIAddVersionKey "FileDescription" "Storely POS"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "AGPL-3.0-only. Based on NodeDR POS."

Section
  ${GetParameters} $0
  nsExec::Exec '"$EXEDIR\runtime\node.exe" "$EXEDIR\app\start.js" $0'
  Pop $1
SectionEnd
