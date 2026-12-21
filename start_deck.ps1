# One-click Hyperion Shield Deck Launcher (auto-detects connected USB Android tablet)
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
$deckDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$logFile = Join-Path $deckDir "server.log"
$errFile = Join-Path $deckDir "server.err.log"

# Ensure adb server is running persistently FIRST
& $adb start-server | Out-Null

# Auto-detect first USB ADB device unless SHIELD_SERIAL env var is set
$serial = $env:SHIELD_SERIAL
if (-not $serial) {
    $serial = (& $adb devices) | Select-String -Pattern '^([A-Za-z0-9]+)\s+device$' | ForEach-Object { $_.Matches[0].Groups[1].Value } | Select-Object -First 1
}

# Start server.py as a detached background process if :8765 isn't already listening
$existing = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
if (-not $existing) {
    Start-Process -FilePath "python" -ArgumentList "-X", "faulthandler", "`"$deckDir\server.py`"" `
        -WorkingDirectory $deckDir `
        -WindowStyle Hidden `
        -RedirectStandardOutput $logFile `
        -RedirectStandardError $errFile
    Start-Sleep -Seconds 2
}

if ($serial) {
    & $adb -s $serial reverse tcp:8765 tcp:8765
    & $adb -s $serial shell "settings put secure immersive_mode_confirmations confirmed; input keyevent KEYCODE_WAKEUP; wm dismiss-keyguard; am start -n com.ben.shielddeck/.MainActivity"
    Write-Host "Shield Deck live on http://127.0.0.1:8765 and USB device $serial!"
} else {
    Write-Host "Shield Deck server live on http://127.0.0.1:8765 (no USB ADB device detected yet)."
}
