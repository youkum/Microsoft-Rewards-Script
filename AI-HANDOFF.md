# AI-HANDOFF · 当前实现交接与审查指南

本文面向接手或审查本仓库的工程师与 AI 编程代理，无需原始对话上下文。当前源码为 `4.3.5`，发布内容与验收见 [2026-12-08 更新说明](RELEASE_NOTES_20261208.md)；4.3.4 时序迁移见 [12 月 7 日说明](RELEASE_NOTES_20261207.md)，安装架构与持久化历史见 [12 月 5 日说明](RELEASE_NOTES_20261205.md)，多选与补跑见 [12 月 3 日说明](RELEASE_NOTES_20261203.md)。历史见 [更新日志](CHANGELOG.md)。仓库为 [youkum/Microsoft-Rewards-Script](https://github.com/youkum/Microsoft-Rewards-Script) 的 `V4-china` 分支，许可为 GPL-3.0-or-later，派生关系见 [第三方声明](THIRD-PARTY-NOTICES.md)。

接手时使用当前源码及本指南。离线 AI 分发包已撤下，相关依赖与运行时按 [开发指南](DEVELOPMENT.md) 安装。

## 1. 当前范围与入口

内嵌 WebUI 提供账号管理、代理测试、任务控制、交互日志、积分历史、通知预测、调度与会话诊断。常规任务负责执行积分活动；独立登录负责单账号认证和按平台保存会话。两种运行共用进程管理器，统计与通知分开处理。

### 2026-12-08：4.3.5 上游同步与拟人化默认开启

国区 `UrlReward` 使用 `ReactFunc.pageRouterStateTree('dashboard')` 的 `__PAGE__ / 0 / 16` 树，保留其他请求的树及余额核实。Server 酱配置进入 `WebhookSchema`，发送使用 `sctapi.ftqq.com`；失败日志只输出固定说明和数字 HTTP 状态码。来源与行为见 [更新日志](CHANGELOG.md)。

`BaseActivity.executed` 由实际活动提交置位，`Activities` 的阶段包装返回布尔值，任务编排据此决定是否等待；无待办、缺令牌或子活动关闭时不额外等待，已提交但失败仍保留间隔。签到失败在本账号保留 `error`，继续阅读和搜索，最终按有效起止余额结算，输出 `ACCOUNT-END` 后用 `ACCOUNT-ERROR` 保留失败和补跑资格。`AccountStats.balanceVerified` 区分有已核实收益的部分失败与未知余额的失败；PushPlus 预测纳入前者，旧记录继续以 `success` 作兼容判断。重复签到响应保留当前收益基线，不用旧余额回写；不要把签到响应的 `activity.p` 直接加到余额中。

三项审查修正：签到预计积分忽略 `last_updated` 并覆盖第七天；重复签到不以旧余额覆盖收益基线；部分失败账号的核实收益参与兑换预测，未知余额不覆盖历史。

`humanize.enabled` 对新安装、缺省段或缺省开关默认开启；显式 `false` 与自定义策略保留。默认工作日 12:00～14:30 静默（进程本地时区）、搜索目标 85%～100%、阅读 7～10 篇、`skipWhenCompletedToday=false`。`searchSettings.scrollRandomResults` 和 `clickRandomResults` 独立默认开启。服务器若原来明确关闭，须另行显式开启并核对环境覆盖，不能声称升级已自动启用。

日志文件追加本地 `YYYY-MM-DD HH:mm:ss.SSS`，推送摘要使用本地秒级时间；按日期保留 90 天，首次写日志时清理。新安装示例 `debugLogs=true`，缺省回退 `false`；日志先受 DEBUG 开关约束，再写文件和应用各输出过滤，保留统计解析标记。

回归位于 `dailyCheckIn.test.js`、`routerStateTree.test.js`、`serverchan.test.js`、`workerExecution.test.js`、`rewardsData.test.js`、`rewardForecast.test.js`、`humanizeDefaults.test.js` 和 `logParser.test.js`。使用模拟 HTTP、合成配置和既有日志解析器。最终安装包构建环境中 217 项全部通过（包含符号链接用例），Go 托盘 5 项通过；Linux amd64 隔离构建及回归通过。本地 EXE 为 `MicrosoftRewardsAssistant-Setup-v4.3.5.exe`，安装包和校验文件不上传 GitHub。服务器已部署 4.3.5，humanize 显式开启，6 个账号、12 条会话记录及通知/历史保留，原调度恢复。GitHub 源码提交以 V4-china 分支记录为准；真实积分入账和通知送达仍需实际任务验收，ARM64 和标准双 Dockerfile 矩阵尚未补验。

| 模块           | 关键文件与职责                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| 运行入口       | `src/index.ts`：账号/集群调度、账号状态重置、`saveLoginOnly()`、任务结算与通知                                      |
| 积分数据       | `src/browser/BrowserFunc.ts`、`FlyoutDashboard.ts`：区域数据读取、映射、余额探测与会话 checkpoint                   |
| 类型与域名     | `src/interface/DashboardData.ts`、`Points.ts`、`src/constants/urls.ts`：数据可信度与区域 URL                        |
| 登录认证       | `src/browser/auth/Login.ts` 及 `methods/`：状态机、安全邮箱/验证码交互、上游会话验证                                |
| 账号配置       | `src/util/Load.ts`、`scripts/credentialEnv.cjs`、`scripts/api/envStore.js`、`accounts.js`：凭据解析、槽位合并与筛选 |
| API/运行管理   | `scripts/api/server.js`、`processManager.js`：鉴权、维护入口、子进程生命周期与运行锁                                |
| 积分展示       | `scripts/api/logParser.js`、`pointsHistory.js`、`scripts/rewardForecast.cjs`：实时增量、持久历史和预测              |
| 前端           | `scripts/api/web/`：原生 ES modules，无独立构建；新模块需加入静态资源白名单                                         |
| 代理测试/显示  | `scripts/api/proxyTester.js`、`scripts/api/web/accounts.js`：CONNECT/TLS 取消、回显备用、完整地址与结果提示         |
| 部署           | `compose.yaml`、`compose.override.yaml`、两个 Dockerfile、`scripts/docker/entrypoint.sh`：API/cron 与持久目录       |
| Windows 安装版 | windows/tray/、windows/installer/、scripts/api/windowsScheduler.js：托盘、本地调度、自包含 staging 与 Inno Setup    |

### Windows 4.3.4 任务间隔对齐

4.3.5 沿用 4.3.4 引入的时序迁移，新配置搜索间隔 15～35 秒、阅读间隔 30～75 秒。托盘启动时调用 `scripts/main/windowsTiming.cjs`，一次性将旧 Windows 配置的间隔、账号间隔 1～3 分钟及顺序执行设置对齐；原子保存后写入 `config/windows-timing-20261207.json`。不得重置任务开关、账号、代理、通知、会话或历史，不得在以后启动覆盖用户新调整。高级环境变量仍优先。迁移历史见 [2026-12-07 更新说明](RELEASE_NOTES_20261207.md)，当前验收见 [12 月 8 日说明](RELEASE_NOTES_20261208.md)。

### Windows 安装版与 4.3.3 持久化修复

`4.3.3` 的 Windows 普通停止先调用不带 `/F` 的进程树结束，只有强制停止或 `API_STOP_TIMEOUT_MS` 超时才追加 `/F`。账号战绩、运行历史、积分历史和补跑匹配使用内部小写邮箱键，显示保留配置原文。`scripts/api/envStore.js` 在每次成功写 `config/accounts.env` 前刷新 `.bak`，首次创建也生成快照；主文件不可读时读取备份。

`windows/tray/` 使用原生 Win32 托盘，向子进程注入 `MRS_APP_DIR`、`MRS_DATA_DIR` 与内置浏览器路径。用户数据保存在 `%LOCALAPPDATA%\MicrosoftRewardsAssistant`；`windows/installer/` 在 `windows/build/stage` 组装 Node、生产依赖、Chromium、应用代码和托盘，再由 Inno Setup 生成单文件安装器。Windows 调度由 `scripts/api/windowsScheduler.js` 轮询 `config/schedule.json`，Linux Docker 继续使用 cron。

2026-12-05 验证：构建通过；核心/API/WebUI 157 项中 154 通过、3 个 Windows 符号链接用例跳过、0 失败；预览 5、性能 8、Go 托盘 4 项通过；ESLint 0 错误、3 个既有警告；Prettier 通过。Windows 安装包归档 4,389 个文件完整性通过，解包后托盘 API 为 `4.3.3`、`windows-scheduler`，内置 Chromium 渲染成功。Linux 候选镜像完成构建、健康检查、cron 读取和 Chromium 渲染；生产式升级前后 `.env`、配置、账号、历史、积分和会话哈希一致。

### 多选运行和失败补跑（2026-12-03）

`accounts.js` 的 `buildSelectedAccountsEnv()` 校验非空正整数数组、去重并保持配置顺序，将所选账号重排为连续槽位，继续设置 `ACCOUNTS_FILTERED=true`。`POST /start` 和 `/restart` 支持 `accountIndexes`，与 `accountIndex`、`excludedAccountIndexes`、`retryFailed: true` 互斥。重试在服务端从最近一条非 login 记录按邮箱匹配当前账号，不复用旧槽位编号；无可重试账号返回 400。

进程启动时 `overrides.accounts` 登记名单，日志维护 `started` 和最终成功状态；退出时将已开始但无结果的账号标为失败，未开始账号保留 null。`RunHistoryStore` 保留等待项但不将其计入账号累计运行/连击统计。仅登录也登记所选账号，继续排除收益及任务统计。`GET /points` 返回 `accountsCompleted`、`retryAccounts`，总览补跑按钮只在空闲且有候选时可用。

`runTasks()` 对未返回结果的账号输出 `ACCOUNT-ERROR`，安全拦截输出 `ACCOUNT-SKIP` 并解析为失败。worker 每完成一个账号立即用现有 `__stats` IPC 上报，主进程按邮箱更新，异常结束补齐缺少的结果。退出监听先于 worker 启动注册，避免启动间隔漏收退出事件。摘要统计本次成功/失败数量，重试不拼入上轮成功账号。`Humanize.ts` 在 `ACCOUNTS_FILTERED=true` 时不读写全局日去重标记；`pointsHistory.js`、`rewardForecast.cjs` 跳过 `started=false && success=null` 的未执行项，保留原余额和统计。回归见 `accounts.test.js`、`processManager.test.js`、`logParser.test.js`、`persistence.test.js`、`server.test.js`、`rewardsData.test.js` 和 `web/ui.test.js`。

限制：未结算状态及日志仍驻内存，强制结束 API/宿主机无法保证恢复当轮结果；不做活动内部续跑或通知自动补发。生产通知送达需部署后另外验证。

2026-12-03 验证：`npm run build`、修改文件 ESLint/Prettier 通过；`npm test` 共 150 项，147 项通过，3 项因 Windows 符号链接权限 `EPERM` 未通过。`node --test scripts/preview/*.test.js` 5 项通过。隔离浏览器验证选择账号 1、3，账号 3 失败后补跑只启动账号 3，页面无 JS 错误。未运行生产积分任务或发送真实通知。 Linux 补验的 150 项核心/API/WebUI、5 项演示和 8 项性能测试全部通过，包括符号链接回归；锁文件、shell 启动/互斥夹具、全仓 lint（0 错误、3 个既有警告）和格式检查通过。

部署验收：维护实例停机备份并验证隔离恢复及 SQLite 完整性；更新前后配置、账号、历史、累计统计和积分历史一致，会话文件字节一致。旧容器日志迁入持久挂载，原计划恢复。标准运行层下载停滞后，核对依赖锁定和 Dockerfile 不变，复用同机旧运行层加入本次 Linux 编译程序；新镜像通过 amd64 原生库、Chromium 和 API/cron 自检。两架构标准构建需查看目标提交 CI；维护没有跑真实积分或发送通知，私有备份和部署细节不进入仓库。

## 2. 区域接口与数据可信度

`getDashboardData()` 的实际顺序：

1. 配置的 HTTP 客户端请求区域 Flyout。
2. 同一区域 Flyout，经浏览器 `page.request.get` 共享 Cookie 请求。
3. 旧 `rewards.bing.com/api/getuserinfo`：同账号尚未失败时最多尝试两次；失败后跳过旧接口，下一账号重置。
4. 本地兼容对象，余额、搜索、活动数据明确标记为未核实。

CN 使用 `cn.bing.com`，其他地区使用 `www.bing.com`。请求 Cookie 按目标 URL 过滤，Referer、Origin 及登录回跳域名保持一致。浏览器备用请求采用 `page.request`，避免页面跨域 Fetch 的 CORS 问题。

余额读取另外可以探测浏览器 Flyout、DOM 文本与 React 快照，不应将它们写成完整 Dashboard 的统一六级流水线。余额可读不代表任务列表或配额可用。

- `DashboardData.dataQuality` 标记 `source`、`balance`、`search`、`activities`。
- `AccountAllPointsSummary.balanceVerified` 表示汇总余额是否核实。
- 缺失额度或活动列表不能当作完成的 `0/0`。依赖该数据的任务必须受控报错。
- 未知起始或最终余额不能结算成功收益。搜索额度增长和签到 HTTP 200 不单独证明入账。
- 每账号重置余额、活动上下文与降级状态，避免跨账号污染。

## 3. 单账号保存登录会话

面板“账号管理”的 **保存登录会话** 调用 `POST /accounts/:index/login`。请求体的 `platform` 支持 `mobile`、`desktop`、`both`（默认，手机端先行）。返回 202，包含 `mode: "login"`、平台与所选账号；无效平台返回 400，已有运行返回 409。完整契约见 [API 文档](scripts/api/README.md#post-accountsindexlogin)。

`buildSingleAccountEnv()` 只选择一个配置账号，并设置 `ACCOUNTS_FILTERED`；通过 `REWARDS_LOGIN_ONLY` 进入维护分支。使用已有账号的密码、代理和指纹，先尝试复用会话，安全邮箱/验证码继续通过实时日志页输入。

维护调用 `login(page, account, true)`，手机端和电脑端都必须通过上游认证余额及搜索额度验证才能保存。每端立即保存并 checkpoint；失败不保存未核实会话，浏览器失败清理不覆盖旧会话。部分平台已成功保存、后续平台失败时，应如实显示结果。

`detectCurrentState()` 在 Bing/Rewards 页面通过共享 Cookie 的区域 Flyout 判断认证。未核实的 `/about` 返回 `SIGN_IN_REQUIRED`，已有有效数据可复用；`chrome-error` 页有限重试区域认证入口。导航失败记录安全的目标与网络码，认证域名失败按域名/错误码去重，退出时移除监听器。不要把代理出口回显或 Bing 首页连通当作整个登录链路可用。

登录状态最多检查 25 次，以最后检测到的 `LOGGED_IN` 决定进入最终验证，第 25 次成功也应继续。耗尽检查时错误保留 `Login timeout: exceeded maximum iterations` 前缀，并附检查次数、最后检测状态、页面主机/路径；日志去除 URL 用户信息、查询参数和片段。相关行为回归位于 `rewardsData.test.js`，错误详情透传由 `logParser.test.js` 覆盖。诊断具体失败仍需对应运行超时前的状态和网络日志。

仅登录跳过 Rewards 活动上下文初始化、奖励 workers、App 活动令牌、每日/静默时间跳过规则和任务通知。成功或失败均显式退出，释放面板运行锁。

`ProcessManager` 在第一条日志前标记 `mode: "login"`，包括早期失败。`GET /history` 保留维护运行；`GET /points/history`、账号运行战绩、收益与预测样本排除维护运行。该端点使用运行控制权限和既有配置，不受账号增删改写入开关限制。

## 4. 账号、鉴权与调度契约

- `config/accounts.env` 优先于 `.env`，按 `ACCOUNT_N_*` 整槽替换，不按字段混合；编号可不连续。API 与机器人使用一致语义，筛选运行禁止重新载入全量账号。
- WebUI 写入 `config/accounts.env`，不改写 `.env`。未被 Web 配置覆盖的基础槽位显示为 `.env` 来源，编辑/删除返回 `NOT_WEB_MANAGED`；不要承诺所有基础账号可直接编辑。
- 凭据文件按数据解析，禁止 Shell `source`、`.`、`eval`。特殊字符与 JSON 双引号转义的兼容要求见 [升级指南](UPGRADE_GUIDE.md#41-凭据文件解析已变更禁止-shell-source)。编辑时空白凭据保留旧值，清除需明确操作。
- API Token 与面板 HMAC/HttpOnly Cookie 认证并存，Cookie 写操作要求 `X-Requested-With`。`/events` 可使用查询参数 token，其余端点不接受该方式。未配置两种凭据时原生 API 可进入 open 模式；默认 Compose 要求 Token，并应配置面板密码。
- Docker 宿主机默认绑定 `127.0.0.1:8890`；容器内为 `0.0.0.0:3010`。远程访问按升级指南使用 SSH 隧道。
- 账号、行为配置、调度及环境覆盖写入开关独立；默认 Compose 会合并 override，当前禁用 `API_ALLOW_ENV_OVERRIDES`。
- Linux 生产调度持久化并应用 cron；Windows 安装版使用进程内 `windowsScheduler`；预览仅保存演示计划。应用失败继续回滚旧文件与旧宿主计划。已保存计划优先于初始环境，维护前显式停用。`GET /schedule` 的 `application` 分别返回 `cron`、`windows-scheduler` 或 `demo-storage`。
- 会话与配置仍可能明文存储。POSIX 权限限制不代表应用加密；Windows 需检查 NTFS ACL。不得发布运行凭据或私有证据。

## 5. 日志、历史与前端契约

保持 `FLOW`、`ACCOUNT-START`、`RUN-END`、`POINTS-ALL` 等解析标记。改日志时同步 `logParser.js` 与测试。DEBUG 活动响应只作诊断；INFO 增量与阅读/搜索累计汇总按同账号、平台、来源补足差额，不能双计。

API 管理的运行结束后，`runHistory.js` 原子保存 `config/run-history.json`：最近记录有数量上限，账号累计统计独立保存；`/history` 跨重启恢复且 `inMemoryOnly: false`，`/accounts` 标记 `statsScope: "lifetime"`。首次从现存积分 JSONL 及 `.1` 导入任务记录，使用时间水位和同时间运行标识去重；后续报表轮转不清零累计。`.bak` 支持恢复，双方损坏时拒绝无声重置。仅登录进入最近运行记录，排除累计收益和账号统计。

积分任务另外追加 `config/points-history.jsonl`，约 5 MB 轮转；直接 `npm start` 不负责 API 持久历史。实时日志及未结束任务仍为内存状态。配置写入共用 `scripts/atomicFile.cjs`，必须解析符号链接真实目标后替换；新 Dockerfile 需携带该模块。旧容器重建前保留根目录活动配置与挂载目录，避免遗漏旧版本写入容器层的最新设置，见升级指南。未知余额及不足样本不能产生确定的兑换预测。

前端用文本节点构建内容，保持静态资源白名单、配置脱敏、凭据保留/清除语义、SSE 合并与刷新取消。保存通知设置和摘要预览不发送消息；真实通知送达需要独立验证。

## 6. 可复现验证与已验证范围

2026-11-25 源码提交 `f5818a2` 已通过构建、126 项核心/API/WebUI 与 5 项预览测试、修改文件的 ESLint/格式检查。Linux amd64 中国版镜像已部署，浏览器实际渲染确认完整代理地址，白名单代理出口回显及 Bing HTTPS 证书校验通过，部署前后持久文件与统计一致。代理测试修复提交 `1d47e92` 的全仓 ESLint 为 0 错误、3 个既有警告。具体范围见 [更新说明](RELEASE_NOTES_20261125.md)，后续提交按实际检查记录核对。

使用 Node.js 24，在目标提交干净检出中执行：

```bash
npm ci --include=optional --ignore-scripts
npm run build
npm test
npm run test:log-parser
npm run test:performance
npm run test:preview
npm run test:platform:lock
npm run lint
npm run format:check
```

需要本地浏览器运行时安装 `npm run install:browser`；Docker 按各 Dockerfile 安装对应浏览器与原生依赖。使用 `npm run preview` 验证模拟面板，不输入真实凭据。具体测试职责和跨架构检查见 [开发指南](DEVELOPMENT.md) 与 [验收指南](CODEX_INSPECTION_GUIDE.md)。

2026-11-19 源码修复验证记录：构建通过，核心/API/WebUI 105 项、性能 8 项、预览 5 项通过；日志解析器 11 项包含在 105 项中。全仓 ESLint 为 0 错误、3 个既有 `any` 警告，已跟踪且支持的文件格式检查通过。测试数量是该次记录，后续以目标提交实际结果为准。文档修订只需格式、链接及源码一致性检查。

修复提交 `bfb2bcd` 的 [CI](https://github.com/youkum/Microsoft-Rewards-Script/actions/runs/44448717681) 已全部通过，包含 validate 与两架构 × 两 Dockerfile 的四个原生容器任务。后续发布需重新核对目标提交。

2026-11-19 部署完成 Docker 构建、健康检查与已保存会话的上游余额/额度读取，实测部分每日/推广/阅读活动入账及账号登录交互，详细历史见 [当日更新说明](RELEASE_NOTES_20261119.md)。2026-11-25 的代理及部署验证见历史说明。2026-12-05 的本地、Linux、Windows 安装包和持久化数据验证见 [当前更新说明](RELEASE_NOTES_20261205.md)。

`scripts/api/rewardsData.test.js` 覆盖区域 Cookie、数据可信度、账号重置、严格保存与退出；HTTP/UI 测试覆盖账号过滤、平台校验、按钮及维护统计隔离。部分核心回归是源码契约检查，不能代替真实上游响应验证。账号、日志、会话与截图仅存私有记录，不属于分发产物。

## 7. 审查与后续修改

- 账号列表的代理标签通过 `formatProxyAddress()` 格式化协议、主机和有效端口，禁止使用 `split(':')[0]` 截取地址。保留旧裸 IP、URL 端口、独立端口覆盖和 IPv6 显示，标签与 title 均不得包含认证凭据或路径参数；代理入口与测试回显出口在各自位置展示。
- 2026-11-25 代理测试修复在 `scripts/api/proxyTester.js`。HTTP(S) CONNECT 自行管理握手与 Socket 错误，超时要取消未分配给请求的底层连接。出口 IP 必须来自回显，全部回显失败后同代理 Bing HTTPS 成功返回 `connected: true` / `IP_ECHO_UNAVAILABLE`，`ok` 仍为 `false`。`http://` 支持 HTTPS 网站转发，`https://` 表示 TLS 代理入口。回归仅使用回环服务和公开合成测试证书，真实代理问题仍需记录协议及目标响应。
- 2026-11-23 收拢分支后，`V4-china` 为唯一保留的维护分支。旧 `main` 通过保留当前 v4 文件的合并策略整合提交历史，旧实现可从合并的第二父提交追溯；格式修复分支已由 `33d9da6` 合入。后续开发以当前 v4 架构和配置为准。
- 按 [验收指南](CODEX_INSPECTION_GUIDE.md) 检查未知数据、重复累计、账号隔离、维护运行退出与历史隔离。
- 核对 API 文档、按钮文案、平台默认值、状态码、区域域名及降级顺序一致。
- 行为改动同步 `CHANGELOG.md`、README、API 文档和相关工程/代理指导文件；正式发布核验相同提交 CI、tag 与镜像 revision。
- 升级或回滚先停止写入，保留旧源码、镜像及匹配的配置/完整会话快照；按 [升级与回滚指南](UPGRADE_GUIDE.md) 操作，不通过删除会话或数据卷解决问题。
