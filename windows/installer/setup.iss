#define MyAppName "Microsoft Rewards 助手"
#ifndef MyAppVersion
  #define MyAppVersion "4.3.5"
#endif
#define MyAppPublisher "youkum (Microsoft-Rewards-Script V4-china)"
#define MyAppURL "https://github.com/youkum/Microsoft-Rewards-Script"
#define MyAppExeName "MicrosoftRewardsTray.exe"

[Setup]
AppId={{B48C7D2A-31E5-4A9E-9A4B-1E7C8D2B5F10}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} v{#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}
DefaultDirName={%LOCALAPPDATA}\Programs\MicrosoftRewardsAssistant
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
DirExistsWarning=no
LicenseFile=..\build\stage\app\LICENSE
OutputDir=..\dist-installer
OutputBaseFilename=MicrosoftRewardsAssistant-Setup-v{#MyAppVersion}
SetupIconFile=..\tray\assets\idle.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
DisableWelcomePage=no
ShowLanguageDialog=no

[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加选项："
Name: "autostart"; Description: "开机自动启动系统托盘管理（推荐，配合定时任务）"; GroupDescription: "附加选项："

[InstallDelete]
; Clean only program binaries/dependencies inside {app} so overwrite installs stay free of stale files,
; while never touching user data under {%LOCALAPPDATA}\MicrosoftRewardsAssistant.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\node"
Type: filesandordirs; Name: "{app}\browsers"

[Files]
Source: "..\build\stage\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{group}\打开数据与配置目录"; Filename: "{%LOCALAPPDATA}\MicrosoftRewardsAssistant"
Name: "{group}\卸载 {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon

[Registry]
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: string; ValueName: "MicrosoftRewardsAssistant"; ValueData: """{app}\{#MyAppExeName}"""; Flags: uninsdeletevalue; Tasks: autostart

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "立即启动 {#MyAppName}（后台系统托盘）"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
var
  CleanUserDataOnUninstall: Boolean;

procedure StopRunningInstances();
var
  TrayExePath: string;
  ResultCode: Integer;
begin
  TrayExePath := ExpandConstant('{app}\MicrosoftRewardsTray.exe');
  if FileExists(TrayExePath) then
  begin
    Exec(TrayExePath, '--shutdown', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;

  Exec('taskkill.exe', '/F /IM MicrosoftRewardsTray.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(400);
end;

function PrepareToInstall(var NeedsRestart: Boolean): string;
begin
  StopRunningInstances();
  Result := '';
end;

function InitializeUninstall(): Boolean;
var
  DataDir: string;
  CmdTail: string;
begin
  CleanUserDataOnUninstall := True;
  DataDir := ExpandConstant('{%LOCALAPPDATA}\MicrosoftRewardsAssistant');
  CmdTail := UpperCase(GetCmdTail());

  if UninstallSilent() then
  begin
    if Pos('/KEEPDATA', CmdTail) > 0 then
      CleanUserDataOnUninstall := False;
  end
  else if DirExists(DataDir) then
  begin
    CleanUserDataOnUninstall :=
      MsgBox(
        '是否同时彻底清理所有用户数据？' + #13#10#13#10 +
        '数据目录：' + DataDir + #13#10 +
        '包含：账号密码配置（accounts.env / .env）、浏览器登录会话（sessions.db）、积分历史、运行日志与界面缓存。' + #13#10#13#10 +
        '• 点击「是」：彻底清除所有配置与残留数据（推荐）' + #13#10 +
        '• 点击「否」：仅卸载程序本体，保留个人数据以便重装',
        mbConfirmation,
        MB_YESNO
      ) = IDYES;
  end;

  StopRunningInstances();
  Result := True;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  DataDir: string;
  AppDir: string;
begin
  if CurUninstallStep = usUninstall then
  begin
    StopRunningInstances();
    RegDeleteValue(HKEY_CURRENT_USER, 'Software\Microsoft\Windows\CurrentVersion\Run', 'MicrosoftRewardsAssistant');
  end
  else if CurUninstallStep = usPostUninstall then
  begin
    AppDir := ExpandConstant('{app}');
    if DirExists(AppDir) then
      DelTree(AppDir, True, True, True);

    if CleanUserDataOnUninstall then
    begin
      DataDir := ExpandConstant('{%LOCALAPPDATA}\MicrosoftRewardsAssistant');
      if DirExists(DataDir) then
        DelTree(DataDir, True, True, True);
    end;
  end;
end;
