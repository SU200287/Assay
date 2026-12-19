; Assay 的 daemon、core 和 MCP 子进程都用安装目录里的 Assay.exe 以 ELECTRON_RUN_AS_NODE=1
; 运行，关闭窗口或托盘后它们仍在后台常驻。electron-builder 默认的 CHECK_APP_RUNNING 只杀一次就
; 判定失败，手动运行安装包会被“Assay 无法关闭”拦住；这里循环强制结束所有 Assay.exe 直到进程真正退出。
!macro customCheckAppRunning
  StrCpy $R1 0
  !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 == 0
    assayKillLoop:
      ; 安装程序自身的文件名带版本号，不会被 IMAGENAME 匹配；/T 连同子进程一起结束。
      nsExec::Exec `"$SYSDIR\cmd.exe" /c taskkill /F /T /IM "${APP_EXECUTABLE_FILENAME}" /FI "USERNAME eq %USERNAME%" >NUL 2>&1`
      Pop $0
      Sleep 600
      !insertmacro FIND_PROCESS "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 == 0
        IntOp $R1 $R1 + 1
        ${If} $R1 >= 20
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY assayKillRetry
          Quit
          assayKillRetry:
          StrCpy $R1 0
        ${EndIf}
        Goto assayKillLoop
      ${EndIf}
  ${EndIf}
!macroend

; 安装包常被直接放在安装目录里运行（例如 E:\软件下载文件\AI\Assay）。旧版卸载器更新时会把
; $INSTDIR 下的文件改名挪走，但正在运行的安装程序自身挪不动，卸载器中止，新安装器便误报
; “Assay 无法关闭”。启动时若发现自身位于已安装目录内，先复制到临时目录再从那里重新运行。
!macro preInit
  ${GetParameters} $R0
  ${GetOptions} $R0 "/relocated" $R1
  ${If} ${Errors}
    ClearErrors
    ReadRegStr $R2 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${If} $R2 != ""
      StrCpy $R2 "$R2\"
      StrLen $R3 $R2
      StrCpy $R4 $EXEPATH $R3
      ${If} $R4 == $R2
        GetTempFileName $R5 "$TEMP"
        Delete "$R5"
        StrCpy $R5 "$R5.exe"
        CopyFiles /SILENT "$EXEPATH" "$R5"
        StrCpy $R3 '"$R5" /relocated'
        StrCpy $R4 "$R3 $R0"
        Exec $R4
        Quit
      ${EndIf}
    ${EndIf}
  ${Else}
    ClearErrors
    ; 等原安装程序退出并释放安装目录里的旧文件，再让旧卸载器开始改名。
    Sleep 800
  ${EndIf}
!macroend
