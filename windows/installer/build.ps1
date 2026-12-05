param(
    [switch]$SkipUpstreamTests,
    [string]$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path,
    [string]$IsccPath = ""
)

$ErrorActionPreference = "Stop"
$WindowsRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$RepoRoot = (Resolve-Path $RepoRoot).Path
$BuildDir = Join-Path $WindowsRoot "build"
$PackagePath = Join-Path $RepoRoot "package.json"

if (-not (Test-Path $PackagePath)) {
    throw "Repository package.json not found at $PackagePath"
}
$Version = (Get-Content $PackagePath -Raw | ConvertFrom-Json).version
if (-not $Version) { throw "Could not read application version from $PackagePath" }
New-Item -ItemType Directory -Force -Path $BuildDir | Out-Null

Write-Host "=== 1/4 构建 TypeScript 与控制面板（v$Version） ==="
Push-Location $RepoRoot
try {
    & npm run build
    if ($LASTEXITCODE -ne 0) { throw "upstream build failed" }
    if (-not $SkipUpstreamTests) {
        & npm test
        if ($LASTEXITCODE -ne 0) { throw "upstream tests failed" }
    }
} finally {
    Pop-Location
}

Write-Host "=== 2/4 生成托盘图标资源并编译 MicrosoftRewardsTray.exe ==="
& python (Join-Path $WindowsRoot "tray\assets\generate_resources.py")
if ($LASTEXITCODE -ne 0) { throw "generate_resources.py failed" }

Push-Location (Join-Path $WindowsRoot "tray")
try {
    & go test -count=1 -v ./...
    if ($LASTEXITCODE -ne 0) { throw "tray go tests failed" }
    & go build -ldflags="-H=windowsgui -s -w" -o (Join-Path $BuildDir "MicrosoftRewardsTray.exe") .
    if ($LASTEXITCODE -ne 0) { throw "tray go build failed" }
} finally {
    Pop-Location
}

Write-Host "=== 3/4 组装自包含运行时与浏览器内核 ==="
& powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "stage.ps1") -RepoRoot $RepoRoot -WindowsRoot $WindowsRoot
if ($LASTEXITCODE -ne 0) { throw "stage.ps1 failed" }

Write-Host "=== 4/4 编译 Inno Setup 一键安装包 ==="
foreach ($f in @((Join-Path $PSScriptRoot "ChineseSimplified.isl"), (Join-Path $PSScriptRoot "setup.iss"))) {
    $text = [System.IO.File]::ReadAllText($f, [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText($f, $text, [System.Text.UTF8Encoding]::new($true))
}

$candidates = @(
    $IsccPath,
    (Join-Path $WindowsRoot ".tools\inno\{app}\ISCC.exe"),
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
$Iscc = $candidates | Select-Object -First 1
if (-not $Iscc) {
    $cmd = Get-Command iscc.exe -ErrorAction SilentlyContinue
    if ($cmd) { $Iscc = $cmd.Source }
}
if (-not $Iscc) {
    throw "ISCC.exe not found. Install Inno Setup 6 or pass -IsccPath <path>."
}

& $Iscc "/DMyAppVersion=$Version" (Join-Path $PSScriptRoot "setup.iss")
if ($LASTEXITCODE -ne 0) { throw "ISCC compilation failed" }

Get-ChildItem (Join-Path $WindowsRoot "dist-installer") -File |
    Sort-Object LastWriteTime -Descending |
    Select-Object Name, @{N="SizeMB";E={[math]::Round($_.Length/1MB, 2)}}, LastWriteTime, FullName
