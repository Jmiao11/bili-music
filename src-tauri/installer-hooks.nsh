!macro NSIS_HOOK_POSTUNINSTALL
!if "${BUNDLEID}" == "com.bili.music"
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
  ${AndIf} $PassiveMode <> 1
    IfSilent bili_keep_data
    SetShellVarContext current
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "安装版与免安装版共用收藏、歌单和播放记录等资料。删除后无法恢复。$\r$\n$\r$\n确定要删除 $APPDATA\bili-music 中的全部资料吗？" /SD IDNO IDYES +2
    Goto bili_keep_data
    RMDir /r "$APPDATA\bili-music"
    bili_keep_data:
  ${EndIf}
!endif
!macroend
