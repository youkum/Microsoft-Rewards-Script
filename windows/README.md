# Windows 安装版构建

该目录复用 Antigravity 已验证的 Windows 托盘与 Inno Setup 方案，当前版本为 `4.3.3`。变更与限制见 [2026-12-05 更新说明](../RELEASE_NOTES_20261205.md)。安装包包含：

- Go 原生系统托盘 `MicrosoftRewardsTray.exe`
- 便携版 `node.exe`
- 生产依赖 `node_modules`
- Patchright Chromium、headless shell、FFmpeg 与 winldd
- 当前仓库编译后的 `dist/`、控制 API 与 WebUI
- Windows 本地 Cron 调度器
- 桌面/开始菜单快捷方式、开机自启动和干净卸载

用户数据固定保存在 `%LOCALAPPDATA%\MicrosoftRewardsAssistant`，覆盖安装不会删除 `config/`、`sessions/`、积分历史、运行日志或通知设置。

## 构建

```powershell
powershell -ExecutionPolicy Bypass -File windows\installer\build.ps1
```

本机暂时无法运行 Linux 专属的 Windows 符号链接测试时，可先完成其余验证，再执行：

```powershell
powershell -ExecutionPolicy Bypass -File windows\installer\build.ps1 -SkipUpstreamTests
```

如果 Inno Setup 不在标准安装位置，可传入：

```powershell
powershell -ExecutionPolicy Bypass -File windows\installer\build.ps1 -IsccPath "D:\tools\Inno Setup 6\ISCC.exe"
```

产物位于 `windows\dist-installer\MicrosoftRewardsAssistant-Setup-v<版本>.exe`。

## 验证

已完成构建后可运行端到端安装、托盘 API、内置浏览器、升级保留数据及卸载测试：

```powershell
powershell -ExecutionPolicy Bypass -File windows\installer\verify-e2e.ps1
```

该测试会使用独立临时安装目录，并要求 `%LOCALAPPDATA%\MicrosoftRewardsAssistant` 不存在，以免触碰真实用户数据。
