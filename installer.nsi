; Per-user, fixed destination. No app data lives in the installation directory.
!include "x64.nsh"
!include "Win\COM.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!define STAGE_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${APP_ID}"
!define HOME_DIR "$LOCALAPPDATA\Programs\Soundstage"
!ifdef APP_BUILD_DIR
  !define PAYLOAD_DIR "${APP_BUILD_DIR}"
!else
  !searchreplace PAYLOAD_DIR "${APP_64}" "${APP_64_NAME}" "win-unpacked"
!endif
; Generated alongside this build only; the uninstaller embeds these exact names.
!include "${PAYLOAD_DIR}\..\soundstage-files.nsh"
Name "${PRODUCT_NAME} ${VERSION}"
Icon "${MUI_ICON}"
UninstallIcon "${MUI_UNICON}"
RequestExecutionLevel user
InstallDir "${HOME_DIR}"
Page instfiles
ShowInstDetails nevershow
UninstPage uninstConfirm
UninstPage instfiles
Var work
Var registered
; Installed-app values an upgrade changes; restored if the upgrade rolls back.
Var priorVersion
Var priorPublisher
Var priorSize
Var tries
; An in-app update never shows this installer. /S /LAUNCH: silent, then open
; Soundstage; its slate stays on screen while the files change (ShowSlate).
; /S /BACKGROUND (an update at sign-in): silent, no slate, then open Soundstage
; with --background (hidden, as the sign-in entry starts it). After a failed
; install either one opens the installed Soundstage again and tells it why
; (--update-failed=<exit code>). /S alone (an update when you quit Soundstage)
; never launches it.
Var launch
; The picture of the slate on screen, or 0.
Var slate

; Soundstage has to close before its files can be replaced, so this process
; shows its slate meanwhile: the picture Soundstage saved beside this file
; (slate.bmp, with /SLATE=x,y,width,height in physical pixels), taken away
; from disk once it shows, which tells Soundstage it can close. Versions up to
; 0.1.2-alpha.8 save none: the same slate from here, in the size that fits the
; main screen. A plain picture window: no input, no taskbar button, never the
; foreground. Anything that fails here only means no picture.
Function ShowSlate
  ; $1 file, $2 x, $3 y, $4 width, $5 height, $6 previous DPI context, $7 bitmap
  System::Call 'user32::DisableProcessWindowsGhosting()'
  System::Call 'user32::SetThreadDpiAwarenessContext(p -4) p.r6'
  StrCpy $1 ""
  ClearErrors
  ${GetOptions} $0 "/SLATE=" $8
  ${IfNot} ${Errors}
  ${AndIf} ${FileExists} "$EXEDIR\slate.bmp"
    StrCpy $1 "$EXEDIR\slate.bmp"
    ${WordFind} $8 "," "+1" $2
    ${WordFind} $8 "," "+2" $3
    ${WordFind} $8 "," "+3" $4
    ${WordFind} $8 "," "+4" $5
  ${Else}
    StrCpy $9 96
    System::Call 'user32::GetDpiForSystem() i.r9'
    ${If} $9 == "error"
      StrCpy $9 96
    ${EndIf}
    InitPluginsDir
    ${If} $9 >= 192
      StrCpy $4 960
      StrCpy $5 540
      File "/oname=$PLUGINSDIR\slate.bmp" "${PROJECT_DIR}\assets\slate-200.bmp"
    ${ElseIf} $9 >= 144
      StrCpy $4 720
      StrCpy $5 405
      File "/oname=$PLUGINSDIR\slate.bmp" "${PROJECT_DIR}\assets\slate-150.bmp"
    ${ElseIf} $9 >= 120
      StrCpy $4 600
      StrCpy $5 338
      File "/oname=$PLUGINSDIR\slate.bmp" "${PROJECT_DIR}\assets\slate-125.bmp"
    ${Else}
      StrCpy $4 480
      StrCpy $5 270
      File "/oname=$PLUGINSDIR\slate.bmp" "${PROJECT_DIR}\assets\slate-100.bmp"
    ${EndIf}
    StrCpy $1 "$PLUGINSDIR\slate.bmp"
    ; The middle of the main screen's work area (SPI_GETWORKAREA), where
    ; Soundstage puts its own.
    System::Call '*(i 0, i 0, i 0, i 0) p.r7'
    System::Call 'user32::SystemParametersInfoW(i 48, i 0, p r7, i 0)'
    System::Call '*$7(i.r2, i.r3, i.r8, i.r9)'
    System::Free $7
    IntOp $2 $2 + $8
    IntOp $2 $2 - $4
    IntOp $2 $2 / 2
    IntOp $3 $3 + $9
    IntOp $3 $3 - $5
    IntOp $3 $3 / 2
  ${EndIf}
  ; IMAGE_BITMAP, LR_LOADFROMFILE
  System::Call 'user32::LoadImageW(p 0, w r1, i 0, i 0, i 0, i 0x10) p.r7'
  ${If} $7 P<> 0
    ; WS_EX_NOACTIVATE|TOOLWINDOW|TOPMOST, WS_POPUP|WS_DISABLED|SS_BITMAP
    System::Call 'user32::CreateWindowExW(i 0x08000088, w "STATIC", w "Soundstage", i 0x8800000E, i r2, i r3, i r4, i r5, p 0, p 0, p 0, p 0) p.r8'
    ${If} $8 P<> 0
      ; STM_SETIMAGE, then HWND_TOPMOST with NOACTIVATE|SHOWWINDOW
      System::Call 'user32::SendMessageW(p r8, i 0x172, p 0, p r7)'
      System::Call 'user32::SetWindowPos(p r8, p -1, i r2, i r3, i r4, i r5, i 0x50)'
      System::Call 'user32::UpdateWindow(p r8)'
      StrCpy $slate $8
    ${EndIf}
  ${EndIf}
  System::Call 'user32::SetThreadDpiAwarenessContext(p r6)'
  Delete "$EXEDIR\slate.bmp"
FunctionEnd

Function .onInit
  StrCpy $launch 0
  StrCpy $slate 0
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/LAUNCH" $1
  ${IfNot} ${Errors}
  ${AndIf} $1 == ""
    StrCpy $launch 1
    ; Versions up to 0.1.2-alpha.8 pass /LAUNCH without /S and expected a
    ; progress window: silent for them too.
    SetSilent silent
    Call ShowSlate
    ${GetParameters} $0
  ${EndIf}
  ClearErrors
  ${GetOptions} $0 "/BACKGROUND" $1
  ${IfNot} ${Errors}
  ${AndIf} $1 == ""
    StrCpy $launch 2
  ${EndIf}
FunctionEnd

; Opens the installed Soundstage the way the in-app update asked for. The
; picture stays until Soundstage shows its own slate (or window) in the same
; place, 15 s at most; it goes with this process.
!macro Relaunch args
  ${If} $launch == 1
    System::Call 'user32::AllowSetForegroundWindow(i -1)'
    Exec '"$INSTDIR\Soundstage.exe"${args}'
    ${If} $slate P<> 0
      StrCpy $tries 0
      ${Do}
        Sleep 50
        FindWindow $0 "Chrome_WidgetWin_1" "Soundstage"
        ${If} $0 P<> 0
          System::Call 'user32::IsWindowVisible(p r0) i.r1'
          ${If} $1 <> 0
            Sleep 150
            ${ExitDo}
          ${EndIf}
        ${EndIf}
        IntOp $tries $tries + 1
      ${LoopUntil} $tries >= 300
    ${EndIf}
  ${ElseIf} $launch == 2
    Exec '"$INSTDIR\Soundstage.exe" --background${args}'
  ${EndIf}
!macroend

!macro Fail code text
  MessageBox MB_OK|MB_ICONEXCLAMATION "${text}" /SD IDOK
  SetErrorLevel ${code}
  Quit
!macroend
; A failed in-app update (/LAUNCH, /BACKGROUND) is silent (/SD) and opens the
; installed Soundstage again, which says so; it tries the update once more at
; the next start and leaves it after a second failure, so you are never left
; without it.
!macro FailReopen code text
  MessageBox MB_OK|MB_ICONEXCLAMATION "${text}" /SD IDOK
  SetErrorLevel ${code}
  ${If} ${FileExists} "$INSTDIR\Soundstage.exe"
    !insertmacro Relaunch " --update-failed=${code}"
  ${EndIf}
  Quit
!macroend

!macro CheckDir dir
  System::Call 'kernel32::GetFileAttributesW(w "${dir}") i.r0'
  ${If} $0 != -1
    IntOp $0 $0 & 0x410 ; directory, not a junction or symbolic link
    IntCmp $0 16 0 unsafe unsafe
  ${EndIf}
!macroend

; Opening the installed image for writing (without truncation) fails while it
; is mapped. Never kill unrelated processes, including a running portable copy.
; An in-app update starts Setup just before Soundstage quits, so wait up to
; 15 seconds (60 tries, 250 ms apart) for the image to be released before
; asking; 30 when Soundstage opens again by itself, since nobody is asked.
!macro CheckClosed
  StrCpy $tries 0
  ${Do}
    ${IfNot} ${FileExists} "$INSTDIR\Soundstage.exe"
      ${ExitDo}
    ${EndIf}
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\Soundstage.exe", i 0x40000000, i 0, p 0, i 3, i 0, p 0) p.r0'
    ${If} $0 P<> -1
      System::Call 'kernel32::CloseHandle(p r0)'
      ${ExitDo}
    ${EndIf}
    ${If} $tries < 60
    ${OrIf} $launch != 0
    ${AndIf} $tries < 120
      IntOp $tries $tries + 1
      Sleep 250
      ${Continue}
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Close Soundstage, then choose Retry. No running application will be stopped." /SD IDCANCEL IDRETRY +2
    Goto busy
  ${Loop}
!macroend

!macro BeginChange mode
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    !insertmacro Fail 1633 "Soundstage requires 64-bit Windows."
  ${EndIf}
  ; One setup at a time. An in-app or silent update waits up to 60 s for
  ; another one to finish (Soundstage reopened while the update started at
  ; quit is still running); a setup run by hand reports it at once.
  StrCpy $tries 0
  ${Do}
    System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\${APP_ID}.setup") p.r0 ?e'
    Pop $1
    StrCmp $0 0 busy
    ${If} $1 != 183
      ${ExitDo}
    ${EndIf}
    ; Our handle to the other setup's mutex would keep it alive: close it.
    System::Call 'kernel32::CloseHandle(p r0)'
    ${If} $launch != 1
    ${AndIf} $launch != 2
    ${AndIfNot} ${Silent}
      Goto busy
    ${EndIf}
    ${If} $tries >= 240
      Goto busy
    ${EndIf}
    IntOp $tries $tries + 1
    Sleep 250
  ${Loop}
  !if "${mode}" == "install"
    ; The setup we waited for installed this same version (Soundstage.exe goes
    ; in last): nothing left to do but open it, or bring it to the front.
    ${If} $launch != 0
    ${AndIf} $tries > 0
    ${AndIf} ${FileExists} "${HOME_DIR}\Soundstage.exe"
      ReadRegStr $1 HKCU "${STAGE_KEY}" "DisplayVersion"
      StrCmp $1 "${VERSION}" done
    ${EndIf}
  !endif
  StrCmp $INSTDIR "${HOME_DIR}" 0 unsafe
  !insertmacro CheckDir "$INSTDIR"
  !insertmacro CheckDir "$INSTDIR\resources"
  !insertmacro CheckDir "$INSTDIR\locales"
  !insertmacro CheckDir "$INSTDIR\resources\native"
  !insertmacro CheckDir "$INSTDIR\resources\native\LICENSES"
  ReadRegStr $registered HKCU "${STAGE_KEY}" "UninstallString"
  ${If} $registered != '"$INSTDIR\Uninstall.exe"'
    !if "${mode}" == "remove"
      Goto unsafe
    !else
      StrCmp $registered "" 0 unsafe
    !endif
  ${EndIf}
  !insertmacro CheckClosed
  ; Both generations are on the same volume so moves never become copies.
  ClearErrors
  CreateDirectory "$INSTDIR"
  GetTempFileName $work "$INSTDIR"
  IfErrors unsafe
  Delete "$work"
  CreateDirectory "$work\old\locales"
  CreateDirectory "$work\old\resources"
  ; Native helpers (resources\native, flat, plus its LICENSES) when this build has them.
  !ifdef SOUNDSTAGE_NATIVE
    CreateDirectory "$work\old\resources\native"
  !endif
  !ifdef SOUNDSTAGE_NATIVE_LICENSES
    CreateDirectory "$work\old\resources\native\LICENSES"
  !endif
  IfErrors unsafe
!macroend

!macro Backup file
  ${If} ${FileExists} "$INSTDIR\${file}"
    StrCmp $registered "" restore
    System::Call 'kernel32::GetFileAttributesW(w "$INSTDIR\${file}") i.r0'
    IntOp $0 $0 & 0x411 ; no directories, reparse points or read-only files
    IntCmp $0 0 0 restore restore
    ClearErrors
    Rename "$INSTDIR\${file}" "$work\old\${file}"
    IfErrors restore
  ${EndIf}
!macroend

!macro RestoreFile file
  ${If} ${FileExists} "$work\old\${file}"
    Rename "$work\old\${file}" "$INSTDIR\${file}"
  ${EndIf}
!macroend

!macro OtherFiles action
  !insertmacro Payload ${action}
  !insertmacro ${action} "Uninstall.exe"
  ; Earlier installers could also include auto-update metadata.
  !insertmacro ${action} "resources\app-update.yml"
!macroend

!macro Replace file
  ClearErrors
  Rename "$work\new\${file}" "$INSTDIR\${file}"
  IfErrors undo
!macroend

!macro UndoFile file
  ${IfNot} ${FileExists} "$work\new\${file}"
    Rename "$INSTDIR\${file}" "$work\new\${file}"
  ${EndIf}
!macroend

!macro FailurePaths
  restore:
    ClearErrors
    !insertmacro OtherFiles RestoreFile
    !insertmacro RestoreFile "Soundstage.exe"
    ${If} ${Errors}
      ; The one message an in-app update shows: Soundstage can't open again
      ; by itself, so silence would leave you with nothing (no /SD).
      ${If} $launch == 1
        MessageBox MB_OK|MB_ICONEXCLAMATION "The update could not restore all files. The previous files are in $work\old. Run the Soundstage installer again to repair it."
        SetErrorLevel 1603
        Quit
      ${EndIf}
      !insertmacro Fail 1603 "Could not restore all files. The previous files are in $work\old."
    ${EndIf}
    RMDir /r "$work"
    !insertmacro FailReopen 1603 "Could not change the installation. Close Soundstage and check the folder permissions and contents."
  busy:
    ${If} $work != ""
      RMDir /r "$work"
    ${EndIf}
    ; Nothing was changed. /LAUNCH opens Soundstage: the one still running
    ; comes to the front, else it starts again. Otherwise it is never
    ; reopened: Soundstage itself, or the other setup, is still running.
    ${If} $launch == 1
      !insertmacro FailReopen 32 "Soundstage or another setup is still running."
    ${EndIf}
    !insertmacro Fail 32 "Soundstage or another setup is still running."
  unsafe:
    !insertmacro FailReopen 1603 "Cannot use this Soundstage installation folder."
!macroend

Section "Install"
  !insertmacro BeginChange install
  !insertmacro StagePayload
  WriteUninstaller "$work\new\Uninstall.exe"
  SetOutPath "$INSTDIR"
  IfErrors restore
  ${StdUtils.HashFile} $0 "SHA2-256" "$work\new\resources\app.asar"
  StrCmp $0 "${ASAR_SHA256}" 0 restore
  CreateDirectory "$INSTDIR\locales"
  CreateDirectory "$INSTDIR\resources"
  !ifdef SOUNDSTAGE_NATIVE
    CreateDirectory "$INSTDIR\resources\native"
  !endif
  !ifdef SOUNDSTAGE_NATIVE_LICENSES
    CreateDirectory "$INSTDIR\resources\native\LICENSES"
  !endif
  IfErrors restore
  ; Take the launcher out first and publish it last. A failed move rolls back.
  !insertmacro CheckClosed
  !insertmacro Backup "Soundstage.exe"
  !insertmacro OtherFiles Backup
  ; Register before replacing files, so a late failure also rolls back the
  ; installed-app entry (restored on upgrade, removed on a first install).
  ReadRegStr $priorVersion HKCU "${STAGE_KEY}" "DisplayVersion"
  ReadRegStr $priorPublisher HKCU "${STAGE_KEY}" "Publisher"
  ReadRegDWORD $priorSize HKCU "${STAGE_KEY}" "EstimatedSize"
  ClearErrors
  WriteRegStr HKCU "${STAGE_KEY}" "DisplayName" "${PRODUCT_NAME}"
  WriteRegStr HKCU "${STAGE_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${STAGE_KEY}" "Publisher" "${COMPANY_NAME}"
  WriteRegStr HKCU "${STAGE_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${STAGE_KEY}" "DisplayIcon" '"$INSTDIR\Soundstage.exe",0'
  WriteRegStr HKCU "${STAGE_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${STAGE_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${STAGE_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${STAGE_KEY}" "NoRepair" 1
  !ifdef ESTIMATED_SIZE
    WriteRegDWORD HKCU "${STAGE_KEY}" "EstimatedSize" ${ESTIMATED_SIZE}
  !endif
  IfErrors undo
  !insertmacro Payload Replace
  !insertmacro Replace "Uninstall.exe"
  !insertmacro Replace "Soundstage.exe"
  RMDir /r "$work"
  ; A first install, or Setup run by hand, adds the shortcuts. An in-app
  ; update (always silent) never brings back one you removed.
  StrCpy $0 1
  ${If} $registered != ""
    ${If} $launch != 0
      StrCpy $0 0
    ${ElseIf} ${Silent}
      StrCpy $0 0
    ${EndIf}
  ${EndIf}
  ${If} $0 == 1
    IfFileExists "$SMPROGRAMS\Soundstage.lnk" +2
      CreateShortcut "$SMPROGRAMS\Soundstage.lnk" "$INSTDIR\Soundstage.exe"
    IfFileExists "$DESKTOP\Soundstage.lnk" +2
      CreateShortcut "$DESKTOP\Soundstage.lnk" "$INSTDIR\Soundstage.exe"
  ${EndIf}
  Goto done
  undo:
    ${If} $registered == ""
      DeleteRegKey HKCU "${STAGE_KEY}"
    ${Else}
      WriteRegStr HKCU "${STAGE_KEY}" "DisplayVersion" $priorVersion
      WriteRegStr HKCU "${STAGE_KEY}" "Publisher" $priorPublisher
      ${If} $priorSize == ""
        DeleteRegValue HKCU "${STAGE_KEY}" "EstimatedSize"
      ${Else}
        WriteRegDWORD HKCU "${STAGE_KEY}" "EstimatedSize" $priorSize
      ${EndIf}
    ${EndIf}
    !insertmacro Payload UndoFile
    !insertmacro UndoFile "Uninstall.exe"
  !insertmacro FailurePaths
  done:
  ; Reached only after a complete install (every failure path quits above).
  !insertmacro Relaunch ""
SectionEnd

; Leave shortcuts alone if another app owns the name or the user retargeted it.
!macro RemoveLink path
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      ${IPersistFile::Load} $1 '("${path}",0).r2'
      ${If} $2 = 0
        ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,4).r2'
        ${If} $2 = 0
        ${AndIf} $3 == "$INSTDIR\Soundstage.exe"
          Delete "${path}"
        ${EndIf}
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
!macroend

; ts3server:// / tsserver:// handlers are registered only from Soundstage's
; opt-in setting (protocol-handler.mjs). Remove a handler only when its open
; command runs THIS installation's Soundstage.exe; another client's handler
; (or a portable Soundstage elsewhere) is left exactly as it is.
!macro RemoveLinkHandler scheme
  ClearErrors
  ReadRegStr $0 HKCU "Software\Classes\${scheme}\shell\open\command" ""
  ${IfNot} ${Errors}
    StrLen $1 "$INSTDIR\Soundstage.exe"
    StrCpy $2 0
    ${Do}
      StrCpy $3 $0 $1 $2
      ${If} $3 == ""
        ${Break}
      ${EndIf}
      ${If} $3 == "$INSTDIR\Soundstage.exe"
        DeleteRegKey HKCU "Software\Classes\${scheme}"
        ${Break}
      ${EndIf}
      IntOp $2 $2 + 1
    ${Loop}
  ${EndIf}
!macroend

; Settings > Behavior "When you sign in to Windows" writes the HKCU Run value
; "Soundstage" (Windows keeps its on/off switch in StartupApproved\Run under
; the same name). Builds before it used Electron's default value name. Remove
; a value only when its command runs THIS installation's Soundstage.exe, and
; its StartupApproved twin with it; anything else is left exactly as it is.
!macro RemoveStartupEntry name
  ClearErrors
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${name}"
  ${IfNot} ${Errors}
    StrLen $1 "$INSTDIR\Soundstage.exe"
    StrCpy $2 0
    ${Do}
      StrCpy $3 $0 $1 $2
      ${If} $3 == ""
        ${Break}
      ${EndIf}
      ${If} $3 == "$INSTDIR\Soundstage.exe"
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${name}"
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${name}"
        ${Break}
      ${EndIf}
      IntOp $2 $2 + 1
    ${Loop}
  ${EndIf}
!macroend

Section "Uninstall"
  !insertmacro BeginChange remove
  !insertmacro Backup "Soundstage.exe"
  !insertmacro OtherFiles Backup
  ClearErrors
  DeleteRegKey HKCU "${STAGE_KEY}"
  IfErrors restore
  ; Only after nothing can roll back: a restored installation keeps its shortcuts.
  !insertmacro RemoveLink "$SMPROGRAMS\Soundstage.lnk"
  !insertmacro RemoveLink "$DESKTOP\Soundstage.lnk"
  !insertmacro RemoveLinkHandler "ts3server"
  !insertmacro RemoveLinkHandler "tsserver"
  !insertmacro RemoveStartupEntry "Soundstage"
  !insertmacro RemoveStartupEntry "electron.app.Soundstage"
  SetOutPath "$TEMP"
  RMDir /r "$work"
  RMDir "$INSTDIR\locales"
  ; Only when empty (never recursive): resources\native\LICENSES, then resources\native.
  RMDir "$INSTDIR\resources\native\LICENSES"
  RMDir "$INSTDIR\resources\native"
  RMDir "$INSTDIR\resources"
  RMDir "$INSTDIR"
  Goto done
  !insertmacro FailurePaths
  done:
SectionEnd
