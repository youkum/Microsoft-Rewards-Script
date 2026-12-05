param(
    [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
    [string]$WindowsRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path $RepoRoot).Path
$WindowsRoot = (Resolve-Path $WindowsRoot).Path
$BuildDir = Join-Path $WindowsRoot "build"
$StageDir = Join-Path $BuildDir "stage"
$TrayExe = Join-Path $BuildDir "MicrosoftRewardsTray.exe"

if (-not (Test-Path $TrayExe)) {
    throw "Tray executable not found at $TrayExe. Build tray first."
}
if (-not (Test-Path (Join-Path $RepoRoot "dist\index.js"))) {
    throw "dist\index.js not found. Run npm run build in $RepoRoot first."
}

Write-Host "[stage] Cleaning previous stage directory..."
if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

Copy-Item -Force $TrayExe (Join-Path $StageDir "MicrosoftRewardsTray.exe")

$NodeSource = (Get-Command node.exe -ErrorAction Stop).Source
$NodeOutDir = Join-Path $StageDir "node"
New-Item -ItemType Directory -Force -Path $NodeOutDir | Out-Null
Copy-Item -Force $NodeSource (Join-Path $NodeOutDir "node.exe")
Write-Host "[stage] Copied Node.js runtime: $NodeSource"

$AppOutDir = Join-Path $StageDir "app"
New-Item -ItemType Directory -Force -Path $AppOutDir | Out-Null
foreach ($file in @("package.json", "package-lock.json", "config.example.json", "env.example", "LICENSE", "README.md", "THIRD-PARTY-NOTICES.md")) {
    $src = Join-Path $RepoRoot $file
    if (Test-Path $src) { Copy-Item -Force $src (Join-Path $AppOutDir $file) }
}
Copy-Item -Recurse -Force (Join-Path $RepoRoot "dist") (Join-Path $AppOutDir "dist")

$ScriptsOut = Join-Path $AppOutDir "scripts"
New-Item -ItemType Directory -Force -Path $ScriptsOut | Out-Null
foreach ($name in @(
    "atomicFile.cjs",
    "credentialEnv.cjs",
    "credentialEnv.d.cts",
    "env.js",
    "forecastHistory.cjs",
    "forecastHistory.d.cts",
    "package.json",
    "rewardForecast.cjs",
    "rewardForecast.d.cts",
    "utils.js"
)) {
    $src = Join-Path $RepoRoot "scripts\$name"
    if (Test-Path $src) { Copy-Item -Force $src (Join-Path $ScriptsOut $name) }
}

$ApiSource = Join-Path $RepoRoot "scripts\api"
$ApiOut = Join-Path $ScriptsOut "api"
New-Item -ItemType Directory -Force -Path $ApiOut | Out-Null
$ApiSourcePrefix = $ApiSource.TrimEnd('\') + '\'
Get-ChildItem $ApiSource -Recurse -File | ForEach-Object {
    $relative = $_.FullName.Substring($ApiSourcePrefix.Length)
    if ($relative -match '(^|\\)fixtures(\\|$)') { return }
    if ($_.Name -like "*.test.js" -or $_.Name -eq "benchmark.mjs" -or $_.Name -eq "README.md") { return }
    $target = Join-Path $ApiOut $relative
    New-Item -ItemType Directory -Force -Path (Split-Path $target -Parent) | Out-Null
    Copy-Item -Force $_.FullName $target
}

$MainSource = Join-Path $RepoRoot "scripts\main"
$MainOut = Join-Path $ScriptsOut "main"
New-Item -ItemType Directory -Force -Path $MainOut | Out-Null
Get-ChildItem $MainSource -File | ForEach-Object { Copy-Item -Force $_.FullName (Join-Path $MainOut $_.Name) }

Write-Host "[stage] Installing production-only npm dependencies into stage/app..."
Push-Location $AppOutDir
try {
    & npm ci --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci --omit=dev failed with exit code $LASTEXITCODE" }
} finally {
    Pop-Location
}

$PlaywrightSrc = if ($env:PLAYWRIGHT_BROWSERS_PATH -and (Test-Path $env:PLAYWRIGHT_BROWSERS_PATH)) {
    $env:PLAYWRIGHT_BROWSERS_PATH
} else {
    Join-Path $env:LOCALAPPDATA "ms-playwright"
}
$BrowsersJsonPath = Join-Path $AppOutDir "node_modules\patchright-core\browsers.json"
$BrowsersManifest = Get-Content $BrowsersJsonPath -Raw | ConvertFrom-Json
$RequiredDirs = @()
foreach ($b in $BrowsersManifest.browsers) {
    if ($b.name -eq "chromium") { $RequiredDirs += "chromium-$($b.revision)" }
    elseif ($b.name -eq "chromium-headless-shell") { $RequiredDirs += "chromium_headless_shell-$($b.revision)" }
    elseif ($b.name -eq "ffmpeg") { $RequiredDirs += "ffmpeg-$($b.revision)" }
    elseif ($b.name -eq "winldd") { $RequiredDirs += "winldd-$($b.revision)" }
}

$BrowsersOutDir = Join-Path $StageDir "browsers"
New-Item -ItemType Directory -Force -Path $BrowsersOutDir | Out-Null
foreach ($dirName in $RequiredDirs) {
    $srcDir = Join-Path $PlaywrightSrc $dirName
    if (-not (Test-Path $srcDir)) {
        Write-Host "[stage] Missing $dirName in $PlaywrightSrc; installing via patchright..."
        $env:PLAYWRIGHT_BROWSERS_PATH = $PlaywrightSrc
        Push-Location $RepoRoot
        try { & npx patchright install chromium } finally { Pop-Location }
    }
    if (-not (Test-Path $srcDir)) { throw "Required browser component $dirName missing at $srcDir" }
    Write-Host "[stage] Copying browser component $dirName..."
    $dstDir = Join-Path $BrowsersOutDir $dirName
    & robocopy $srcDir $dstDir /E /MT:8 /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "robocopy failed copying $srcDir (exit $LASTEXITCODE)" }
}

$totalMB = [math]::Round(((Get-ChildItem $StageDir -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB), 2)
Write-Host "[stage] Staging complete: $StageDir ($totalMB MB uncompressed)"
