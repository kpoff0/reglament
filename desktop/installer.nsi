Unicode true
ManifestDPIAware true
SetFont "Segoe UI" 10
RequestExecutionLevel user
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"

Name "Reglatrix"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Reglatrix"
InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "InstallLocation"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1049 "ProductName" "Reglatrix"
VIAddVersionKey /LANG=1049 "FileDescription" "Установщик Reglatrix для Windows"
VIAddVersionKey /LANG=1049 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1049 "LegalCopyright" "Copyright (c) 2026 kpoff0"
BrandingText "Reglatrix"

!define MUI_ICON "${PAYLOAD}\Reglatrix.ico"
!define MUI_UNICON "${PAYLOAD}\Reglatrix.ico"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "${ASSETS}\header.bmp"
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ASSETS}\welcome.bmp"
!define MUI_BGCOLOR "FFFFFF"
!define MUI_TEXTCOLOR "21182F"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Установка Reglatrix"
!define MUI_WELCOMEPAGE_TEXT "Reglatrix откроется в отдельном окне Windows. Мастер установит приложение и добавит ярлык на рабочий стол.$\r$\n$\r$\nЛокальная база создаётся при первом запуске. Для работы с OpenRouter понадобится ваш API-ключ.$\r$\n$\r$\nНажмите «Далее», чтобы выбрать папку приложения."
!define MUI_DIRECTORYPAGE_TEXT_TOP "Выберите папку программы. Документы и настройки будут храниться отдельно, в профиле Windows."
!define MUI_FINISHPAGE_TITLE "Reglatrix установлен"
!define MUI_FINISHPAGE_TEXT "Откройте приложение с ярлыка. Настройки OpenRouter и перенос данных из прежней копии доступны в меню «Данные»."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Reglatrix.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Открыть Reglatrix"
!define MUI_UNCONFIRMPAGE_TEXT_TOP "Удаление уберёт файлы программы и ярлыки. Документы, расчёты и настройки останутся в профиле Windows."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Russian"

Var isolated

Function .onInit
    ${IfNot} ${RunningX64}
        MessageBox MB_ICONSTOP "Для Reglatrix требуется 64-разрядная Windows 10 или 11."
        Abort
    ${EndIf}
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "/ISOLATED" $isolated
    ${If} ${Errors}
        StrCpy $isolated "0"
    ${Else}
        StrCpy $isolated "1"
    ${EndIf}
FunctionEnd

Function .onVerifyInstDir
    IfFileExists "$INSTDIR\.reglatrix-install" existing
    ClearErrors
    FindFirst $0 $1 "$INSTDIR\*"
    IfErrors valid
    probe:
        StrCmp $1 "." next
        StrCmp $1 ".." next
        FindClose $0
        Abort
    next:
        ClearErrors
        FindNext $0 $1
        IfErrors empty
        Goto probe
    empty:
        FindClose $0
        Goto valid
    existing:
        ${If} $isolated == "1"
            Abort
        ${EndIf}
    valid:
FunctionEnd

Function RequireClosedApp
    System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Local\Reglatrix.Desktop") p.r0'
    ${If} $0 != 0
        System::Call 'kernel32::CloseHandle(p r0)'
        MessageBox MB_ICONEXCLAMATION "Закройте окно Reglatrix перед продолжением." /SD IDOK
        Abort
    ${EndIf}
FunctionEnd

Section "Reglatrix"
    Call .onVerifyInstDir
    ${If} $isolated == "0"
        Call RequireClosedApp
    ${EndIf}
    SetRegView 32
    ReadRegStr $0 HKLM "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    ${If} $0 == ""
    ${OrIf} $0 == "0.0.0.0"
        ReadRegStr $0 HKCU "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" "pv"
    ${EndIf}
    ${If} $0 == ""
    ${OrIf} $0 == "0.0.0.0"
        SetOutPath "$PLUGINSDIR"
        File "${ASSETS}\MicrosoftEdgeWebview2Setup.exe"
        DetailPrint "Установка компонента Microsoft WebView2…"
        ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" /silent /install' $1
        ${If} $1 != 0
            MessageBox MB_ICONSTOP "Не удалось установить Microsoft WebView2. Проверьте подключение к интернету." /SD IDOK
            SetErrorLevel 1
            Abort
        ${EndIf}
    ${EndIf}

    SetOutPath "$INSTDIR"
    File /r "${PAYLOAD}\*"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    ${If} $isolated == "0"
        CreateShortcut "$DESKTOP\Reglatrix.lnk" "$INSTDIR\Reglatrix.exe" "" "$INSTDIR\Reglatrix.ico" 0
        CreateShortcut "$SMPROGRAMS\Reglatrix.lnk" "$INSTDIR\Reglatrix.exe" "" "$INSTDIR\Reglatrix.ico" 0
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "DisplayName" "Reglatrix"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "DisplayVersion" "${VERSION}"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "Publisher" "kpoff0"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "DisplayIcon" '"$INSTDIR\Reglatrix.exe",0'
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "InstallLocation" "$INSTDIR"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "UninstallString" '"$INSTDIR\Uninstall.exe"'
        WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "NoModify" 1
        WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "NoRepair" 1
    ${EndIf}
SectionEnd

Section Uninstall
    System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "Local\Reglatrix.Desktop") p.r0'
    ${If} $0 != 0
        System::Call 'kernel32::CloseHandle(p r0)'
        MessageBox MB_ICONEXCLAMATION "Закройте окно Reglatrix перед удалением." /SD IDOK
        Abort
    ${EndIf}
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix" "InstallLocation"
    ${If} $0 == $INSTDIR
        Delete "$DESKTOP\Reglatrix.lnk"
        Delete "$SMPROGRAMS\Reglatrix.lnk"
        DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Reglatrix"
    ${EndIf}
    !include "${ASSETS}\uninstall-files.nsh"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR"
SectionEnd
