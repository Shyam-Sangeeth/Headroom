# Renders tools/preview.html (sample data) with headless Chrome into docs/screenshots/<tab>.png, one per tab.
$root = Split-Path $PSScriptRoot -Parent
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
New-Item -ItemType Directory -Force "$root\docs\screenshots" | Out-Null
$preview = ([Uri](Join-Path $root 'tools\preview.html')).AbsoluteUri
foreach ($shot in @(@('usage', 3150), @('cache', 1070), @('limits', 1290), @('tips', 640), @('settings', 540))) {
    $tab, $height = $shot
    $out = Join-Path $root "docs\screenshots\$tab.png"
    & $chrome --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size=340,$height --allow-file-access-from-files --virtual-time-budget=2000 --screenshot="$out" "$preview`?tab=$tab" 2>$null | Out-Null
    Write-Output $out
}
