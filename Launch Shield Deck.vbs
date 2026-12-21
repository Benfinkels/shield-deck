Set fso = CreateObject("Scripting.FileSystemObject")
deckDir = fso.GetParentFolderName(WScript.ScriptFullName)
Set WshShell = CreateObject("WScript.Shell")
WshShell.Run "powershell.exe -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & deckDir & "\start_deck.ps1""", 0, False
