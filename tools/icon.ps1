# Draws media/icon.png (the Marketplace icon, 128 px, transparent corners) from docs/logo.svg with headless Chrome or
# Edge. The activity bar icon, media/icon.svg, is drawn by hand: keep it a one-colour version of the logo.
$root = Split-Path $PSScriptRoot -Parent
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$page = Join-Path $env:TEMP 'headroom-icon.html'
$logo = ([Uri](Join-Path $root 'docs\logo.svg')).AbsoluteUri
Set-Content -Path $page -Encoding UTF8 -Value "<html><body style=`"margin:0;background:transparent`"><img src=`"$logo`" width=`"128`" height=`"128`" style=`"display:block`"></body></html>"
$out = Join-Path $root 'media\icon.png'
& $chrome --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --default-background-color=00000000 --window-size=128,128 --allow-file-access-from-files --screenshot="$out" ([Uri]$page).AbsoluteUri 2>$null | Out-Null
Remove-Item $page
Write-Output $out
