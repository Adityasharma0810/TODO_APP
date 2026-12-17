; Never delete portable data or the previous version's database.
; Overrides both the dialog checkbox and /DELETEAPPDATA.
!macro NSIS_HOOK_PREUNINSTALL
  StrCpy $DeleteAppDataCheckboxState 0
!macroend
