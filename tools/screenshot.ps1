# Renders tools/preview.html (sample data) with headless Chrome or Edge into docs/screenshots/, one picture per README
# section, each cut to the height of what it shows. -Only limits-early,limits redraws just those.
param([string[]]$Only)
Add-Type -AssemblyName System.Drawing
$root = Split-Path $PSScriptRoot -Parent
$chrome = @("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$dir = Join-Path $root 'docs\screenshots'
New-Item -ItemType Directory -Force $dir | Out-Null
$pages = @{ preview = ([Uri](Join-Path $root 'tools\preview.html')).AbsoluteUri; notifications = ([Uri](Join-Path $root 'tools\notifications.html')).AbsoluteUri }

# Name, the page's query, and the page: preview.html (the panel: the tab, and which of its sections) unless it says
# notifications.html (VS Code's notifications and status bar items, drawn with Headroom's texts).
$shots = @(
    @('overview', 'tab=usage&section=1&nav=on'),
    @('tokens', 'tab=usage&section=3'),
    @('where-tokens-went', 'tab=usage&section=4&open=mcp'),
    @('models', 'tab=usage&section=5'),
    @('biggest', 'tab=usage&section=6'),
    @('usage-collapsed', 'tab=usage&section=1,2,3,4,5,6&nav=on&collapsed=limits,credits,tokens,spend,models,biggest&menu=models'),
    @('usage-sections', 'tab=settings&section=4&sections=limits,credits,tokens,spend,models,biggest'),
    @('cost-api', 'tab=usage&billing=api&section=3'),
    @('cache', 'tab=cache&section=1,2'),
    @('tips', 'tab=tips&section=1'),
    @('limits', 'tab=limits&section=1,3'),
    @('limits-early', 'tab=limits&section=1,3&early=on'),
    @('limit-settings', 'tab=limits&section=2'),
    @('settings', 'tab=settings&section=1'),
    @('usage-figures', 'tab=settings&section=2'),
    @('api-prices', 'tab=settings&section=3'),
    @('remote-control', 'tab=rc&rc=on&section=1&nav=on'),
    @('beta-features', 'tab=settings&section=5'),
    @('accounts', 'tab=accounts&section=1'),
    @('signin-banner', 'tab=usage&section=0&banner=on'),
    @('notification-alert', 'shot=alert', 'notifications'),
    @('notification-switch', 'shot=alert-switch', 'notifications'),
    @('notification-continued', 'shot=continued', 'notifications'),
    @('notification-reminder', 'shot=reminder', 'notifications'),
    @('notification-early', 'shot=early', 'notifications'),
    @('statusbar', 'shot=statusbar', 'notifications')
)

# Cuts off the rows of plain background below the content, keeping a small margin.
function Limit-ToContent([string]$file) {
    $bmp = [System.Drawing.Bitmap]::FromFile($file)
    $rect = New-Object System.Drawing.Rectangle 0, 0, $bmp.Width, $bmp.Height
    $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $bytes = New-Object byte[] ($data.Stride * $bmp.Height)
    [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
    $bmp.UnlockBits($data)
    $bg = [BitConverter]::ToInt32($bytes, ($bmp.Height - 1) * $data.Stride)
    $last = 0
    for ($y = $bmp.Height - 1; $y -ge 0 -and $last -eq 0; $y--) {
        for ($x = 0; $x -lt $bmp.Width; $x += 2) {
            if ([BitConverter]::ToInt32($bytes, $y * $data.Stride + $x * 4) -ne $bg) { $last = $y; break }
        }
    }
    $height = [Math]::Min($bmp.Height, $last + 24)
    $cut = $bmp.Clone((New-Object System.Drawing.Rectangle 0, 0, $bmp.Width, $height), $bmp.PixelFormat)
    $bmp.Dispose()
    $cut.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
    $cut.Dispose()
}

foreach ($shot in $shots | Where-Object { -not $Only -or $Only -contains $_[0] }) {
    $name = $shot[0]; $query = $shot[1]
    $page = if ($shot.Count -gt 2) { $pages[$shot[2]] } else { $pages.preview }
    $out = Join-Path $dir "$name.png"
    & $chrome --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 --window-size=$(if ($shot.Count -gt 2) { 480 } else { 340 }),2400 --allow-file-access-from-files --virtual-time-budget=2000 --screenshot="$out" "$page`?$query" 2>$null | Out-Null
    Limit-ToContent $out
    Write-Output $out
}
