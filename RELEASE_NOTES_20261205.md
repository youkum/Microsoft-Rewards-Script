# 2026-12-05 更新说明：Windows 安装版与持久化修复（4.3.3）

本版本将项目版本调整为有效的 SemVer `4.3.3`，修复 Windows 运行控制与账号统计持久化边界，并重新提供可直接分发的 Windows 自包含安装器。Linux Docker 的现有数据目录、Compose 配置和调度格式保持兼容。

## 主要变更

### Windows 停止流程

普通停止在 Windows 上先请求结束进程树；只有明确强制停止或超过 `API_STOP_TIMEOUT_MS` 后才追加 `/F`。这样给当前账号、浏览器关闭和运行记录结算留出处理时间。强制关闭 API、容器或宿主机时，尚未结算的当前运行仍不保证恢复。

### 账号累计与邮箱大小写

账号战绩、运行历史、积分历史和重试匹配使用不区分大小写的内部邮箱键。仅修改 `.env` 或 `config/accounts.env` 中邮箱的大小写时，不再把同一账号拆成两条记录或让累计值看起来清零；界面继续显示当前配置中的邮箱原文。

### 账号文件备份与恢复

`config/accounts.env` 每次成功写入前刷新 `.bak`，首次创建也生成恢复快照。主文件不可读时会尝试读取最新备份；下一次编辑会按备份内容重新生成主文件。备份仍含密码、代理凭据和 TOTP，必须与主文件同等保护。

### Windows 一键安装版

`windows/` 提供可重复构建的托盘安装方案：

- Go 原生系统托盘 `MicrosoftRewardsTray.exe`；
- 内嵌 Node.js、生产依赖和 Patchright Chromium/headless shell；
- 中文 WebUI、账号管理、代理测试、通知、积分历史与独立登录；
- Windows 本地 Cron 调度，无需安装 Linux `crontab`；
- 桌面/开始菜单快捷方式、开机自启动和卸载；
- 用户数据保存于 `%LOCALAPPDATA%\MicrosoftRewardsAssistant`，覆盖安装不删除配置、会话、通知或积分历史。

构建与验证命令见 [Windows 打包指南](windows/README.md)。

## 兼容与升级

Linux Docker 继续使用原 `.env`、整个 `config/` 和 `sessions/` 挂载目录。升级时先等待任务空闲，停止容器并备份完整部署目录；随后使用新源码构建候选镜像，先检查健康状态和内置浏览器，再切换生产镜像。不要删除 `config/run-history.json`、`config/points-history.jsonl` 或 `sessions.db`。

Windows 安装版会覆盖程序文件，并保留 `%LOCALAPPDATA%\MicrosoftRewardsAssistant` 下的用户数据。升级前仍应关闭托盘程序和后台任务，备份该目录。

## 验证记录

- TypeScript 构建通过。
- 核心/API/WebUI：157 项中 154 项通过、3 项跳过、0 失败；跳过项仅为无符号链接权限的 Windows 会话中的 Docker 符号链接回归。
- 演示测试 5/5、性能测试 8/8、Go 托盘测试 4/4。
- ESLint 0 错误，保留 3 个既有 `any` 警告；Prettier 全部通过。
- `npm audit --omit=dev` 为 0；完整开发依赖图另有 2 个可修复告警（ESLint 链路中的 `cross-spawn` critical 与 `minimatch` low），不属于生产运行时依赖。
- Windows 安装包归档完整性校验覆盖 4,389 个文件；解包后的托盘 API 返回 `4.3.3`，Windows 调度类型正确，内置 Chromium 完成无头页面渲染。
- Linux 候选镜像完成 TypeScript 构建、API 健康检查、cron 调度读取和 Chromium 渲染。
- 生产式升级前后 `.env`、`config.json`、`accounts.env`、运行历史、积分历史和会话数据库哈希一致；升级后 API 为 `idle`，`07:00 Asia/Shanghai` 计划保留。

GitHub fork 的 Actions 当前因使用规模被暂停，因此本版本以本地和手动隔离容器验证为准；重新启用 Actions 后仍应核对目标提交的双架构、双 Dockerfile CI。自动化会话缺少 Windows `HKCU` 写权限，真实快捷方式安装/卸载需在普通 Windows 桌面会话再做一次验收。

## 实测限制

- 账号失败补跑仍以账号为单位，不是活动内部断点续跑。
- 强制终止前未完成的当前运行可能丢失内存中的结算状态。
- 通知发送成功只表示服务接受请求，不代表已读。
- Windows 安装包未做商业代码签名，SmartScreen 可能显示“未知发布者”。
