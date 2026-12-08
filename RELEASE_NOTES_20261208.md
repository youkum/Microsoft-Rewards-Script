# 2026-12-08 更新说明：上游修复与拟人化默认开启（4.3.5）

当前版本为 `4.3.5`，Windows 自包含安装包为 `MicrosoftRewardsAssistant-Setup-v4.3.5.exe`。本页记录发布内容、验证和部署结果。源码及文档维护在 [V4-china 分支](https://github.com/youkum/Microsoft-Rewards-Script/tree/V4-china)；本次安装包和校验文件仅保留在构建机器的 `windows/dist-installer/`，不上传 GitHub。

## 四项上游补丁

来源为 [chiihero/Microsoft-Rewards-Script 的 V4-china 分支](https://github.com/chiihero/Microsoft-Rewards-Script/tree/V4-china)，按当前国内版契约局部移植。

1. **国区活动请求**：参考 `e1d85e5c`，UrlReward 使用与页面一致的 `__PAGE__ / 0 / 16` 路由树。领取奖励和其他请求保留原树，收益仍由核实余额决定。
2. **Server 酱**：参考 `22b371b2`，配置校验保留可选 `webhook.serverchan`，发送使用 `sctapi.ftqq.com`。非 429 失败输出固定说明和数字 HTTP 状态码，不输出 send key、请求 URL 或敏感响应正文；保留原队列节流与 429 行为，不改通知统计协议。
3. **空等待**：参考 `516962f1` 等提交，阶段根据实际提交标记决定等待；无待办、活动关闭或缺令牌时跳过空等，已提交但失败仍保留间隔。额外奖励缺少 action 时跳过领取前等待。
4. **每日签到**：参考 `eb24ca29`、`164882f2`，区分重复签到、核实余额增长、到账未确认和请求失败。签到失败继续后续活动，保留已核实收益，同时将错误带入账号记录、摘要和补跑候选；`activity.p` 不能直接生成余额。

## 三项审查修正

1. 签到预计积分忽略 `last_updated` 刷新时间，按未完成标记及当前签到进度计算，并包含第七天奖励。
2. 重复签到响应中的旧余额不覆盖当前收益基线，不凭旧响应制造新增或负收益。
3. 部分失败账号的核实余额和收益仍参与 PushPlus 兑换预测；未知余额占位值不覆盖历史，旧记录保留兼容判断。

## 拟人化与日志默认行为

新安装或缺省 `humanize` / `enabled` 默认开启，显式 `enabled:false` 和自定义策略保留。旧部署明确关闭时需要另行显式启用；检查 `CONFIG_HUMANIZE_ENABLED` 等环境覆盖后，以机器人下次启动的有效配置验收。

| 参数                              | 默认策略                            |
| --------------------------------- | ----------------------------------- |
| `humanize.enabled`                | `true`，保留显式 `false`            |
| `humanize.skipWhenCompletedToday` | `false`                             |
| `humanize.quietHours`             | 工作日 12:00～14:30，按进程本地时区 |
| `humanize.searchTargetRatio`      | 0.85～1，即 85%～100%               |
| `humanize.readToEarnArticles`     | 7～10 篇                            |

空静默数组和自定义范围保留。静默时段会挂起任务，随机目标可能留下部分额度；滚动、点击及随机间隔继续由 `searchSettings` 独立控制。

日志文件按本地日期写入数据目录 `logs/YYYY-MM-DD.log`，追加 `YYYY-MM-DD HH:mm:ss.SSS` 时间；摘要采用本地 `YYYY-MM-DD HH:mm:ss`。每进程首次写日志清理 90 天前的日期日志。示例 `debugLogs=true`，缺省回退仍为 `false`，显式开关与环境覆盖保留；DEBUG 响应不累计收益，现有日志标记与统计解析协议保留。

安装包 SHA-256 为 `85469CFEBB5E10EA07DB65DE02D7069023D4FA32A80B4D4801AE69F6F92B225F`。

## 升级与数据保留

Windows 等待当前任务结束、退出托盘后，用目标 EXE 覆盖安装，无需卸载或清除数据。4.3.5 沿用 [4.3.4 时序迁移](RELEASE_NOTES_20261207.md)：首次迁移搜索 15～35 秒、阅读 30～75 秒、账号间隔 1～3 分钟和顺序执行；保留 `config/windows-timing-20261207.json`，不重复覆盖之后的用户编辑。账号、代理、会话、通知、调度及历史继续使用原数据目录。

服务器升级先停任务、停调度并备份配置及持久目录，复用原挂载。旧配置显式 `humanize.enabled=false` 的服务器，另行启用后核对时区及策略；升级前后分别比较持久数据和会话。迁移与回滚步骤见 [升级指南](UPGRADE_GUIDE.md)，Windows 构建见 [安装版说明](windows/README.md)。

## 验收目标与命令

本地 Windows x64、Node.js 26.14.0 已完成 4.3.5 构建和完整回归。安装包构建环境中 217 项全部通过（包括符号链接用例），Go 托盘 5 项通过。Linux amd64、Node.js 24.23.0 的隔离构建、回归、性能与预览检查通过，候选镜像的 impit 和 Chromium 渲染自检通过。

可复现命令如下：

```sh
npm run build
npm test
npm run test:log-parser
npm run test:performance
npm run test:preview
npm run test:platform:lock
npm run lint
npm run format:check
```

定向回归：

```sh
node --test scripts/api/routerStateTree.test.js scripts/api/serverchan.test.js scripts/api/workerExecution.test.js scripts/api/dailyCheckIn.test.js scripts/api/rewardsData.test.js scripts/api/rewardForecast.test.js scripts/api/humanizeDefaults.test.js scripts/api/logParser.test.js
```

Windows 构建及托盘测试，在仓库根目录执行：

```powershell
powershell -ExecutionPolicy Bypass -File windows\installer\build.ps1
go -C windows/tray test -count=1 -v ./...
Get-FileHash -Algorithm SHA256 windows\dist-installer\MicrosoftRewardsAssistant-Setup-v4.3.5.exe
```

使用隔离目录检查 EXE 归档、内置 Node/Chromium、托盘 API 的 `4.3.5` 和 `windows-scheduler`、覆盖升级与数据保留；端到端安装条件见 [Windows 验证说明](windows/README.md#验证)。服务器另行检查源码提交/镜像 revision、健康状态、cron、时区、humanize 有效值及数据保留。真实积分入账和通知送达须分别记录，模拟回归或健康接口不代替这些结果。

## 发布验证记录

| 项目              | 状态与证据                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 最终构建与回归    | 本地和安装包构建通过，安装包构建的 217 项测试全通过，Go 托盘 5 项通过；Linux 隔离构建及验证通过                                    |
| GitHub 源码与文档 | 本次源码及文档发布到 V4-china，提交记录以仓库页面为准；Windows 安装包和校验文件仅保留本地                                          |
| Windows EXE       | 已生成，4,390 个归档条目完整性通过；隔离升级保留 3 个模拟账号及 6 份账号/会话/历史等文件，重启保留后续手动配置；内置 Chromium 通过 |
| 服务器部署        | 服务器 API 为 4.3.5、healthy/idle，humanize 显式启用，原计划恢复；6 个账号、12 条会话记录及通知/历史保留                           |
| 真实积分与通知    | 真实积分及通知送达需后续任务验收；本次验收使用合成任务和公开运行自检                                                               |

服务器发布复用已安装运行层；先确认锁定依赖图一致，再在隔离 Linux 环境编译和测试后组装候选镜像。首次切换因 SQLite 的 WAL/SHM 缓存哈希变化自动回滚，经核对 12 条会话数据和完整性一致，改用逻辑数据核验后完成部署。保留了部署备份和回滚镜像。当前验证覆盖 amd64，ARM64 与标准双 Dockerfile 矩阵仍需在目标提交的 Actions 中补验；截至本次发布核对，尚未取得该提交的云端运行记录。

历史记录保留于 [更新日志](CHANGELOG.md)；完整验收口径见 [验收指南](CODEX_INSPECTION_GUIDE.md)。
