; Per-user, fixed destination. No app data lives in the installation directory.
!include "x64.nsh"
!include "Win\COM.nsh"
!include "FileFunc.nsh"
!include "WinMessages.nsh"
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
; /LAUNCH (from Soundstage's in-app update): close the progress window and
; open Soundstage after a successful install. /S /BACKGROUND (an update at
; sign-in): silent, then open Soundstage with --background (hidden, as the
; sign-in entry starts it). After a failed install either one opens the
; installed Soundstage again. /S alone (an update when you quit Soundstage)
; never launches it.
Var launch

Function .onInit
  StrCpy $launch 0
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/LAUNCH" $1
  ${IfNot} ${Errors}
  ${AndIf} $1 == ""
    StrCpy $launch 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $0 "/BACKGROUND" $1
  ${IfNot} ${Errors}
  ${AndIf} $1 == ""
    StrCpy $launch 2
  ${EndIf}
FunctionEnd

; Opens the installed Soundstage the way the in-app update asked for.
!macro Relaunch
  ${If} $launch == 1
    Exec '"$INSTDIR\Soundstage.exe"'
  ${ElseIf} $launch == 2
    Exec '"$INSTDIR\Soundstage.exe" --background'
  ${EndIf}
!macroend
; An in-app update (/LAUNCH): progress only. Title "Updating Soundstage",
; no Back/Next/Cancel buttons, no details list (ShowInstDetails nevershow
; below); it closes by itself and reopens Soundstage.
Function .onGUIInit
  ${If} $launch == 1
    SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:Updating ${PRODUCT_NAME}"
    GetDlgItem $0 $HWNDPARENT 1
    ShowWindow $0 ${SW_HIDE}
    GetDlgItem $0 $HWNDPARENT 2
    ShowWindow $0 ${SW_HIDE}
    GetDlgItem $0 $HWNDPARENT 3
    ShowWindow $0 ${SW_HIDE}
  ${EndIf}
FunctionEnd

!macro Fail code text
  MessageBox MB_OK|MB_ICONEXCLAMATION "${text}" /SD IDOK
  SetErrorLevel ${code}
  Quit
!macroend
; A failed in-app update (/LAUNCH, /BACKGROUND) opens the installed
; Soundstage again after the message: it tries the update once more at that
; start and drops it after a second failure, so you are never left without it.
!macro FailReopen code text
  MessageBox MB_OK|MB_ICONEXCLAMATION "${text}" /SD IDOK
  SetErrorLevel ${code}
  ${If} ${FileExists} "$INSTDIR\Soundstage.exe"
    !insertmacro Relaunch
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
; 15 seconds (60 tries, 250 ms apart) for the image to be released before asking.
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
  ; One setup at a time. An in-app or silent update waits up to 30 s for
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
    ${If} $tries >= 120
      Goto busy
    ${EndIf}
    IntOp $tries $tries + 1
    Sleep 250
  ${Loop}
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
      !insertmacro Fail 1603 "Could not restore all files. The previous files are in $work\old."
    ${EndIf}
    RMDir /r "$work"
    !insertmacro FailReopen 1603 "Could not change the installation. Close Soundstage and check the folder permissions and contents."
  busy:
    ${If} $work != ""
      RMDir /r "$work"
    ${EndIf}
    ; Never reopened: Soundstage itself, or the other setup, is still running.
    !insertmacro Fail 32 "Soundstage or another setup is still running."
  unsafe:
    !insertmacro FailReopen 1603 "Cannot use this Soundstage installation folder."
!macroend

Section "Install"
  ${If} $launch == 1
    DetailPrint "Installing v${VERSION}. ${PRODUCT_NAME} reopens when it's done."
    ; Keep that line: later file operations go to the hidden list only.
    SetDetailsPrint listonly
  ${EndIf}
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
  ; update (/LAUNCH, /BACKGROUND or silent) never brings back one you removed.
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
  ${If} $launch != 0
    SetAutoClose true
  ${EndIf}
  !insertmacro Relaunch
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
