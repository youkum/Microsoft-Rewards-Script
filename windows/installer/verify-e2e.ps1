param(
    [string]$WorkspaceRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Version = (Get-Content (Join-Path $RepoRoot "package.json") -Raw | ConvertFrom-Json).version
$SetupExe = Join-Path $WorkspaceRoot "dist-installer\MicrosoftRewardsAssistant-Setup-v$Version.exe"
if (-not (Test-Path $SetupExe)) {
    throw "Installer not found: $SetupExe"
}

$TestInstallDir = Join-Path $env:TEMP "mrs-e2e-install-$([guid]::NewGuid().ToString('N').Substring(0,8))"
$DefaultDataDir = Join-Path $env:LOCALAPPDATA "MicrosoftRewardsAssistant"
$DesktopShortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) "Microsoft Rewards 助手.lnk"
$StartMenuDir = Join-Path ([Environment]::GetFolderPath('Programs')) "Microsoft Rewards 助手"
$RunKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$RunValue = "MicrosoftRewardsAssistant"
$UninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{B48C7D2A-31E5-4A9E-9A4B-1E7C8D2B5F10}_is1"

if (Test-Path $DefaultDataDir) {
    throw "Refusing to run E2E test: $DefaultDataDir already exists on this machine."
}

$RunningExisting = Get-Process -Name "MicrosoftRewardsTray" -ErrorAction SilentlyContinue
if ($RunningExisting) {
    throw "Refusing to run E2E test: MicrosoftRewardsTray is already running."
}

Write-Host "[e2e] 1. Running silent install -> $TestInstallDir"
$instProc = Start-Process -FilePath $SetupExe -ArgumentList "/VERYSILENT", "/NORESTART", "/DIR=`"$TestInstallDir`"", "/TASKS=`"desktopicon,autostart`"" -Wait -PassThru
if ($instProc.ExitCode -ne 0) {
    throw "Installer exited with code $($instProc.ExitCode)"
}

try {
    $TrayExe = Join-Path $TestInstallDir "MicrosoftRewardsTray.exe"
    $NodeExe = Join-Path $TestInstallDir "node\node.exe"
    $UninsExe = Join-Path $TestInstallDir "unins000.exe"

    foreach ($p in @($TrayExe, $NodeExe, $UninsExe, (Join-Path $TestInstallDir "app\dist\index.js"), (Join-Path $TestInstallDir "app\scripts\api\server.js"), (Join-Path $TestInstallDir "browsers\chromium-1248"), (Join-Path $TestInstallDir "browsers\chromium_headless_shell-1248"), $DesktopShortcut, $StartMenuDir)) {
        if (-not (Test-Path $p)) {
            throw "Expected installed path missing: $p"
        }
    }

    $regRun = (Get-ItemProperty -Path $RunKey -Name $RunValue -ErrorAction Stop).$RunValue
    if (-not $regRun.Contains($TestInstallDir)) {
        throw "Autostart registry entry mismatch: $regRun"
    }
    Write-Host "[e2e]    Install layout, shortcuts, and autostart verified."

    Write-Host "[e2e] 2. Launching MicrosoftRewardsTray.exe..."
    $trayProc = Start-Process -FilePath $TrayExe -PassThru

    $BaseUrl = "http://127.0.0.1:8890"
    $healthy = $false
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 300
        try {
            $h = Invoke-RestMethod -Uri "$BaseUrl/health" -TimeoutSec 2
            if ($h.ok -eq $true) {
                $healthy = $true
                break
            }
        } catch {
            # still starting
        }
    }
    if (-not $healthy) {
        throw "Tray Control API did not become healthy on $BaseUrl within timeout."
    }
    Write-Host "[e2e]    Tray + Node Control API healthy on $BaseUrl."

    # Give tray message loop a brief moment to process wmTrayRefresh after __API_READY__
    Start-Sleep -Milliseconds 500

    # Verify hidden tray window exists (must pass IntPtr.Zero for lpWindowName!) and responds cleanly
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class Win32Check {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string lpClassName, IntPtr lpWindowName);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint Msg, UIntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);
}
"@
    $hwnd = [Win32Check]::FindWindow("MicrosoftRewardsTrayHiddenWindow", [IntPtr]::Zero)
    if ($hwnd -eq [IntPtr]::Zero) {
        throw "MicrosoftRewardsTrayHiddenWindow not found!"
    }
    $res = [UIntPtr]::Zero
    $ping = [Win32Check]::SendMessageTimeout($hwnd, 0, [UIntPtr]::Zero, [IntPtr]::Zero, 2, 2000, [ref]$res)
    if ($ping -eq [IntPtr]::Zero) {
        throw "MicrosoftRewardsTrayHiddenWindow is unresponsive to Windows messages!"
    }

    $shellTray = [Win32Check]::FindWindow("Shell_TrayWnd", [IntPtr]::Zero)
    $trayLogPath = Join-Path $DefaultDataDir "logs\tray-service.log"
    $trayLog = ""
    for ($j = 0; $j -lt 15; $j++) {
        $trayLog = Get-Content $trayLogPath -Raw -Encoding UTF8
        if ($trayLog -match "\[tray\] 托盘状态已就绪:.*空闲") {
            break
        }
        Start-Sleep -Milliseconds 200
    }
    if ($trayLog -match "未能加载内置图标") {
        throw "Tray log reported icon load error:`n$trayLog"
    }
    if ($shellTray -ne [IntPtr]::Zero -and $trayLog -match "Shell_NotifyIconW.*失败") {
        throw "Tray log reported Shell_NotifyIconW error while Shell_TrayWnd exists:`n$trayLog"
    }
    if ($trayLog -notmatch "__API_READY__") {
        throw "Tray log missing __API_READY__:`n$trayLog"
    }
    if ($trayLog -notmatch "\[tray\] 托盘状态已就绪:.*空闲") {
        throw "Tray message loop did not transition tooltip to ready/idle after __API_READY__:`n$trayLog"
    }
    if ($shellTray -eq [IntPtr]::Zero) {
        Write-Host "[e2e]    Tray window responsive and tooltip transitioned to ready (Shell_TrayWnd absent in headless session)."
    } else {
        Write-Host "[e2e]    Tray hidden window responsive and icon/API log clean."
    }

    # Verify WebUI HTML
    $html = Invoke-WebRequest -Uri "$BaseUrl/" -Headers @{ Accept = "text/html" } -UseBasicParsing
    if ($html.Content -notmatch "Microsoft Rewards") {
        throw "WebUI HTML unexpected"
    }

    # Verify clean initial accounts (no dummy email@example.com)
    $accts = Invoke-RestMethod -Uri "$BaseUrl/accounts"
    if ($accts.count -ne 0) {
        throw "Expected 0 initial accounts, got $($accts.count)"
    }

    # Verify reveal config + PATCH config
    $cfg = Invoke-RestMethod -Uri "$BaseUrl/config?reveal=1"
    if ($cfg.redacted -ne $false) {
        throw "Expected /config?reveal=1 to return unredacted config in local open mode"
    }
    $headers = @{ "X-Requested-With" = "XMLHttpRequest"; "Content-Type" = "application/json" }
    $null = Invoke-RestMethod -Method Patch -Uri "$BaseUrl/config" -Headers $headers -Body '{"headless":true}'
    $cfgAfter = Invoke-RestMethod -Uri "$BaseUrl/config?reveal=1"
    if ($cfgAfter.config.headless -ne $true) {
        throw "PATCH /config did not persist headless=true"
    }

    # Verify Windows native scheduler PUT /schedule
    $sched = Invoke-RestMethod -Method Put -Uri "$BaseUrl/schedule" -Headers $headers -Body '{"enabled":true,"cron":"0 8 * * *","excludedAccountIndexes":[]}'
    if ($sched.application -ne "windows-scheduler" -or $sched.enabled -ne $true -or $sched.cron -ne "0 8 * * *") {
        throw "Unexpected /schedule response: $($sched | ConvertTo-Json -Compress)"
    }

    # Verify account CRUD in DataDir
    $created = Invoke-RestMethod -Method Post -Uri "$BaseUrl/accounts" -Headers $headers -Body '{"email":"e2e-test@example.com","langCode":"zh-CN","geoLocale":"CN"}'
    if ($created.created -ne $true -or -not (Test-Path (Join-Path $DefaultDataDir "config\accounts.env"))) {
        throw "POST /accounts did not persist to $DefaultDataDir\config\accounts.env"
    }
    $null = Invoke-RestMethod -Method Delete -Uri "$BaseUrl/accounts/$($created.slot)" -Headers $headers

    Write-Host "[e2e] 3. Verifying bundled Chromium launch isolated from host ms-playwright cache..."
    $emptyLocal = Join-Path $env:TEMP "mrs-empty-local-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    New-Item -ItemType Directory -Force -Path $emptyLocal | Out-Null
    try {
        $prevLocal = $env:LOCALAPPDATA
        $prevBrowsers = $env:PLAYWRIGHT_BROWSERS_PATH
        $env:LOCALAPPDATA = $emptyLocal
        $env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $TestInstallDir "browsers"
        Push-Location (Join-Path $TestInstallDir "app")
        try {
            $launchOut = & $NodeExe -e "import('patchright').then(async ({chromium}) => { for (const headless of [true, false]) { const b = await chromium.launch({headless}); console.log('ok:' + headless + ':' + b.version()); await b.close(); } })"
            if ($LASTEXITCODE -ne 0) {
                throw "Bundled patchright launch failed"
            }
            Write-Host "[e2e]    Bundled browsers launched cleanly: $($launchOut -join ' | ')"
        } finally {
            Pop-Location
            $env:LOCALAPPDATA = $prevLocal
            if ($null -eq $prevBrowsers) { Remove-Item Env:PLAYWRIGHT_BROWSERS_PATH -ErrorAction SilentlyContinue } else { $env:PLAYWRIGHT_BROWSERS_PATH = $prevBrowsers }
        }
    } finally {
        Remove-Item -Recurse -Force $emptyLocal -ErrorAction SilentlyContinue
    }

    Write-Host "[e2e] 3.5 Verifying direct overwrite install preserves accounts, config, schedule, logs, and sessions..."
    $keepEmail = "keep-upgrade@example.com"
    $null = Invoke-RestMethod -Method Post -Uri "$BaseUrl/accounts" -Headers $headers -Body "{`"email`":`"$keepEmail`",`"langCode`":`"zh-CN`",`"geoLocale`":`"CN`"}"
    $keepSessionFile = Join-Path $DefaultDataDir "sessions\sessions.db"
    $keepLogFile = Join-Path $DefaultDataDir "logs\custom-history.log"
    $keepEnvFile = Join-Path $DefaultDataDir ".env"
    [System.IO.File]::WriteAllText($keepSessionFile, "SESSION_KEEP_MARKER_v1", [System.Text.UTF8Encoding]::new($false))
    [System.IO.File]::WriteAllText($keepLogFile, "LOG_KEEP_MARKER_v1`n", [System.Text.UTF8Encoding]::new($false))
    Add-Content -Path $keepEnvFile -Value "# CUSTOM_ENV_KEEP_MARKER=1" -Encoding UTF8

    $upgradeProc = Start-Process -FilePath $SetupExe -ArgumentList "/VERYSILENT", "/NORESTART", "/DIR=`"$TestInstallDir`"", "/TASKS=`"desktopicon,autostart`"" -Wait -PassThru
    if ($upgradeProc.ExitCode -ne 0) {
        throw "Overwrite upgrade installer exited with code $($upgradeProc.ExitCode)"
    }

    # Relaunch Tray after overwrite install and verify all persisted user data remained intact
    $trayProc = Start-Process -FilePath $TrayExe -PassThru
    $healthyAfterUpgrade = $false
    for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 300
        try {
            $h2 = Invoke-RestMethod -Uri "$BaseUrl/health" -TimeoutSec 2
            if ($h2.ok -eq $true) { $healthyAfterUpgrade = $true; break }
        } catch {}
    }
    if (-not $healthyAfterUpgrade) {
        throw "Tray Control API did not come back healthy after overwrite upgrade."
    }

    $acctsAfterUpgrade = Invoke-RestMethod -Uri "$BaseUrl/accounts"
    if ($acctsAfterUpgrade.count -lt 1 -or -not ($acctsAfterUpgrade.accounts | Where-Object { $_.email -eq $keepEmail })) {
        throw "Account data lost after overwrite upgrade!"
    }
    $cfgAfterUpgrade = Invoke-RestMethod -Uri "$BaseUrl/config?reveal=1"
    if ($cfgAfterUpgrade.config.headless -ne $true) {
        throw "Config setting (headless=true) lost after overwrite upgrade!"
    }
    $schedAfterUpgrade = Invoke-RestMethod -Uri "$BaseUrl/schedule"
    if ($schedAfterUpgrade.enabled -ne $true -or $schedAfterUpgrade.cron -ne "0 8 * * *") {
        throw "Schedule setting lost after overwrite upgrade!"
    }
    if ((Get-Content $keepSessionFile -Raw -Encoding UTF8) -ne "SESSION_KEEP_MARKER_v1") {
        throw "Session file modified or lost after overwrite upgrade!"
    }
    if ((Get-Content $keepLogFile -Raw -Encoding UTF8) -notmatch "LOG_KEEP_MARKER_v1") {
        throw "Log file modified or lost after overwrite upgrade!"
    }
    if ((Get-Content $keepEnvFile -Raw -Encoding UTF8) -notmatch "CUSTOM_ENV_KEEP_MARKER=1") {
        throw ".env customization lost after overwrite upgrade!"
    }
    Write-Host "[e2e]    Overwrite install preserved accounts, .env, config, schedule, sessions, and logs 100%!"

    Write-Host "[e2e] 4. Running uninstaller while Tray + API are actively running..."
    $uninsProc = Start-Process -FilePath $UninsExe -ArgumentList "/VERYSILENT", "/NORESTART" -Wait -PassThru
    if ($uninsProc.ExitCode -ne 0) {
        throw "Uninstaller exited with code $($uninsProc.ExitCode)"
    }
    Start-Sleep -Milliseconds 800

    # Assert clean uninstall
    $leftoverTray = Get-Process -Name "MicrosoftRewardsTray" -ErrorAction SilentlyContinue
    if ($leftoverTray) {
        throw "MicrosoftRewardsTray.exe is still running after uninstall!"
    }
    $leftoverChild = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
        $_.ExecutablePath -and $_.ExecutablePath.StartsWith($TestInstallDir, [System.StringComparison]::OrdinalIgnoreCase)
    }
    if ($leftoverChild) {
        throw "Leftover processes from install dir still running after uninstall: $($leftoverChild.Name -join ', ')"
    }
    foreach ($gone in @($TestInstallDir, $DefaultDataDir, $DesktopShortcut, $StartMenuDir, $UninstallKey)) {
        if (Test-Path $gone) {
            throw "Leftover path/registry exists after clean uninstall: $gone"
        }
    }
    $runProp = Get-ItemProperty -Path $RunKey -Name $RunValue -ErrorAction SilentlyContinue
    if ($runProp) {
        throw "Leftover HKCU Run autostart value exists after uninstall!"
    }

    Write-Host "[e2e] ALL E2E CHECKS PASSED: install, tray, WebUI API, Windows scheduler, bundled Chromium, and clean uninstall!"
} finally {
    # Safety cleanup only if test failed mid-way
    if (Test-Path $TestInstallDir) {
        Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
            $_.ExecutablePath -and $_.ExecutablePath.StartsWith($TestInstallDir, [System.StringComparison]::OrdinalIgnoreCase)
        } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        $uninsFallback = Join-Path $TestInstallDir "unins000.exe"
        if (Test-Path $uninsFallback) {
            Start-Process -FilePath $uninsFallback -ArgumentList "/VERYSILENT", "/NORESTART" -Wait -ErrorAction SilentlyContinue | Out-Null
        }
        Remove-Item -Recurse -Force $TestInstallDir -ErrorAction SilentlyContinue
    }
    if (Test-Path $DefaultDataDir) {
        Remove-Item -Recurse -Force $DefaultDataDir -ErrorAction SilentlyContinue
    }
}
