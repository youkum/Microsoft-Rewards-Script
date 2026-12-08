# Windows 安装版构建

该目录复用 Antigravity 已验证的 Windows 托盘与 Inno Setup 方案，当前源码版本为 `4.3.5`。本次上游补丁、拟人化默认值及验收见 [2026-12-08 更新说明](../RELEASE_NOTES_20261208.md)，4.3.4 时序迁移历史见 [12 月 7 日说明](../RELEASE_NOTES_20261207.md)，安装架构见 [12 月 5 日说明](../RELEASE_NOTES_20261205.md)。安装包包含：

- Go 原生系统托盘 `MicrosoftRewardsTray.exe`
- 便携版 `node.exe`
- 生产依赖 `node_modules`
- Patchright Chromium、headless shell、FFmpeg 与 winldd
- 当前仓库编译后的 `dist/`、控制 API 与 WebUI
- Windows 本地 Cron 调度器
- 桌面/开始菜单快捷方式、开机自启动和干净卸载

用户数据固定保存在 `%LOCALAPPDATA%\MicrosoftRewardsAssistant`，覆盖安装不会删除 `config/`、`sessions/`、积分历史、运行日志或通知设置。

本次 4.3.5 安装包及 SHA-256 校验文件仅保留在构建机器的 `windows/dist-installer/`，不上传 GitHub。GitHub 同步源码、构建脚本和指导文档，其他使用者可按下文自行构建。

4.3.5 沿用 4.3.4 的首次启动时序迁移：搜索间隔 15～35 秒、阅读间隔 30～75 秒、账号间隔 1～3 分钟，账号及手机/电脑搜索顺序执行。仅修改这些字段，保留任务开关、账号、代理、通知、计划及历史数据；完成标记为 `config/windows-timing-20261207.json`，之后启动保留用户新调整的间隔。更新前配置保留在数据目录的 `config.json.bak`。高级 `.env` 中的 `CONFIG_*` 覆盖仍生效。

新安装或缺省 humanize 配置默认开启，显式 `enabled:false` 及自定义策略保留。默认工作日 12:00～14:30 静默、搜索 85%～100%、阅读 7～10 篇，当天去重关闭；时间按进程本地时区。滚动与点击独立控制。日志文件按本地日期保留 90 天，带毫秒时间；推送摘要带秒级时间，新示例 DEBUG 开启。四项上游补丁与三项审查修正的范围见本次更新说明。

旧版用户先等待任务结束并退出托盘，再直接运行新版安装包覆盖安装；无需卸载或清理数据。首次启动后在面板确认间隔即可，无需重新添加账号或主动清除登录会话。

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

4.3.5 目标产物为 `windows\dist-installer\MicrosoftRewardsAssistant-Setup-v4.3.5.exe`。生成后记录 SHA-256，核对归档和托盘 API 的 `version: "4.3.5"`、`application: "windows-scheduler"`，再检查内置 Chromium 与升级数据保留。4.3.5 已生成安装包并完成归档、隔离升级和内置浏览器验证；服务器已核对版本、humanize、健康、原计划及账号/会话/历史保留。真实积分与通知送达仍需实际任务验收。

## 验证

已完成构建后可运行端到端安装、托盘 API、内置浏览器、升级保留数据及卸载测试：

```powershell
powershell -ExecutionPolicy Bypass -File windows\installer\verify-e2e.ps1
```

该测试会使用独立临时安装目录，并要求 `%LOCALAPPDATA%\MicrosoftRewardsAssistant` 不存在，以免触碰真实用户数据。
