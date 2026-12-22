!macro customInstall
  ; Register only a project-owned ProgID and OpenWithProgids entries under HKCU.
  ; Never overwrite existing .md/.markdown default handlers or UserChoice.
  WriteRegStr HKCU "Software\Classes\MdReaderRTL.Markdown" "" "Md Reader RTL Markdown Document"
  WriteRegStr HKCU "Software\Classes\MdReaderRTL.Markdown\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr HKCU "Software\Classes\MdReaderRTL.Markdown\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr HKCU "Software\Classes\.md\OpenWithProgids" "MdReaderRTL.Markdown" ""
  WriteRegStr HKCU "Software\Classes\.markdown\OpenWithProgids" "MdReaderRTL.Markdown" ""
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

!macro customUnInstall
  ; Remove only our owned ProgID and OpenWithProgids values; never delete extension keys or other classes.
  DeleteRegKey HKCU "Software\Classes\MdReaderRTL.Markdown"
  DeleteRegValue HKCU "Software\Classes\.md\OpenWithProgids" "MdReaderRTL.Markdown"
  DeleteRegValue HKCU "Software\Classes\.markdown\OpenWithProgids" "MdReaderRTL.Markdown"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend
