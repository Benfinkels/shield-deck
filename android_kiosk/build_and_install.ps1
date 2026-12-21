$ErrorActionPreference = "Stop"
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
$bt = "$sdk\build-tools\36.0.0"
$androidJar = "$sdk\platforms\android-35\android.jar"
$adb = "$sdk\platform-tools\adb.exe"
$serial = $env:SHIELD_SERIAL
if (-not $serial) {
    $serial = (& $adb devices) | Select-String -Pattern '^([A-Za-z0-9]+)\s+device$' | ForEach-Object { $_.Matches[0].Groups[1].Value } | Select-Object -First 1
}
if (-not $serial) { throw "No USB ADB device detected. Set SHIELD_SERIAL or connect tablet." }

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$out = Join-Path $dir "build"
if (Test-Path $out) { Remove-Item $out -Recurse -Force }
New-Item -ItemType Directory -Path "$out\classes", "$out\dex" | Out-Null

Write-Host "1. Compiling Java (Java 8 bytecode for Android 7)..."
& javac -source 1.8 -target 1.8 -classpath $androidJar -d "$out\classes" "$dir\MainActivity.java"
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "2. Converting bytecode to DEX..."
& "$bt\d8.bat" --min-api 24 --lib $androidJar --output "$out\dex" "$out\classes\com\ben\shielddeck\*.class"
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "3. Linking APK with aapt2..."
& "$bt\aapt2.exe" link -o "$out\unsigned.apk" -I $androidJar --manifest "$dir\AndroidManifest.xml" --min-sdk-version 24 --target-sdk-version 28
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "4. Adding classes.dex and aligning..."
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open("$out\unsigned.apk", "Update")
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$out\dex\classes.dex", "classes.dex") | Out-Null
$zip.Dispose()

& "$bt\zipalign.exe" -f -p 4 "$out\unsigned.apk" "$out\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }

Write-Host "5. Signing debug APK..."
$ks = Join-Path $dir "debug.keystore"
if (-not (Test-Path $ks)) {
    & keytool -genkeypair -v -keystore $ks -storepass android -alias androiddebugkey -keypass android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=ShieldDeck,O=Hyperion,C=US" | Out-Null
}
& "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:android --key-pass pass:android --out "$out\ShieldDeck.apk" "$out\aligned.apk"
if ($LASTEXITCODE -ne 0) { throw "apksigner failed" }

Write-Host "6. Installing onto Shield Tablet K1 ($serial)..."
& $adb -s $serial install -r "$out\ShieldDeck.apk"
if ($LASTEXITCODE -ne 0) { throw "adb install failed" }
Write-Host "SUCCESS: ShieldDeck.apk installed!"
