; Custom NSIS rules for KandelaDesk uninstaller.
; Keeps %APPDATA%\KandelaDesk and %APPDATA%\KandelaDesk-UserData intact by default,
; and exposes an UNCHECKED-by-default option with explicit confirmation warning.

!macro customUnInstallSection
  Section /o "un.Also delete my KandelaDesk data (WARNING: permanently deletes all sessions, trades, backups & market data)" SEC_DELETE_USERDATA
    ${IfNot} ${isUpdated}
      ${IfNot} ${Silent}
        MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "WARNING: You selected 'Also delete my KandelaDesk data'.$\r$\n$\r$\nThis will permanently delete all saved sessions, trades, drawings, journals, local backups, and imported market data under %APPDATA%\KandelaDesk.$\r$\n$\r$\nAre you sure you want to permanently delete your data?" IDNO skip_delete_userdata
      ${EndIf}
      DetailPrint "Removing KandelaDesk user data folders as explicitly requested..."
      SetShellVarContext current
      RMDir /r "$APPDATA\KandelaDesk"
      RMDir /r "$APPDATA\KandelaDesk-UserData"
      ${IfNot} ${Silent}
        skip_delete_userdata:
      ${EndIf}
    ${EndIf}
  SectionEnd
!macroend
