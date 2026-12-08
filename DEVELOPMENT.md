# 开发、验证与升级

当前入口为 `V4-china` 的 `4.3.5` 源码、[2026-12-08 更新说明](RELEASE_NOTES_20261208.md) 与 [AI 交接指南](AI-HANDOFF.md)。离线 AI 分发包已撤下，依赖与浏览器按本指南安装。

## 平台范围与验证状态

当前容器目标为 Linux x86-64 (`linux/amd64`) 和 ARM64 (`linux/arm64`)，使用 Node.js 24 + Debian Bookworm/glibc。32 位 x86、ARMv7、Alpine/musl 不在这次支持范围内。Windows x64 除本地源码运行外，还提供 `windows/` 自包含托盘安装版；安装包内嵌 Node、生产依赖和 Chromium。本次没有验证 Windows ARM 或 macOS ARM 的原生运行。

两个 Dockerfile 都按目标架构安装 npm optional 原生包，并由锁定版本的 Patchright CLI 安装 Chromium headless shell 和系统库。不要跨架构复制 `node_modules` 或浏览器缓存。

CI 的 `container-smoke` 矩阵在原生 amd64、ARM64 runner 分别构建 `Dockerfile` 和 `Dockerfile.cn`，共四个检查。运行自检时覆盖应用 entrypoint、禁用外网，只访问容器内部回环服务；检查 Node/浏览器 ELF 架构、impit HTTP 请求和 Chromium 页面渲染。自检不读取账号或启动 cron。

2026-11-19 本地 Windows 环境已验证构建、测试、lint 和格式；部署环境完成 Docker 构建与健康检查，并用已保存会话核实上游余额与搜索额度。修复提交 `bfb2bcd` 的 [CI](https://github.com/youkum/Microsoft-Rewards-Script/actions/runs/44448717681) 及四个原生容器任务全部通过，覆盖两架构与两 Dockerfile。后续发布仍需核对目标提交；单一部署环境的运行证据不能替代矩阵检查。

## 日常验证

```bash
npm ci --include=optional --ignore-scripts
npm run build
npm test
npm run test:log-parser
npm run test:performance
npm run test:preview
bash scripts/tests/docker-fixtures.sh
npm run lint
npm run format:check
npm run test:platform:lock
npm run benchmark:api
```

格式检查由 `Validate` 和 PR 的 `Formatting Check` 执行；合入 `V4-china` 后，`Formatting Repair` 工作流运行 `npm run format`，有差异时向同一分支创建或更新修复 PR。自动创建 PR 需要在仓库 Actions 设置中允许 GitHub Actions 创建和批准拉取请求。使用默认 `GITHUB_TOKEN` 创建的 PR 不会自动触发其他 PR 工作流，审查前应手动运行 `Validate` 和 `Formatting Check` 并选择修复分支，或推送修复提交触发检查。

`npm test` 自动包含 `scripts/api/*.test.js` 和 `scripts/api/web/*.test.js`。HTTP 合约测试复制代码到临时目录，使用假账号和有限本地 mock 进程。测试不需要真实凭证。没有 Windows 符号链接权限时，3 个 Docker 符号链接回归会显式跳过；Linux 发布检查仍必须执行这些用例。

4.3.5 四项上游补丁使用 `routerStateTree.test.js`、`serverchan.test.js`、`workerExecution.test.js`、`dailyCheckIn.test.js` 和 `rewardsData.test.js` 验证请求头、配置保留、脱敏告警、执行标记、空等及签到隔离；三项审查修正覆盖签到预计积分与第七天、重复签到不改基线、部分失败的核实收益参与预测。`humanizeDefaults.test.js` 新增 3 项检查新安装/缺省开启及显式关闭、自定义值保留；日志标记继续通过解析回归。最终 Windows 安装包构建环境中 217 项全部通过（包括符号链接用例），Go 托盘 5 项通过；Linux amd64 隔离构建及回归通过。安装包及校验文件仅保留本地，GitHub 发布源码和文档；真实积分入账、通知送达及 ARM64/标准双 Dockerfile 矩阵仍需另行验收。

Windows x64 安装包和托盘验证：

```powershell
powershell -ExecutionPolicy Bypass -File windows\installer\build.ps1
go -C windows/tray test -count=1 -v ./...
```

默认构建先运行完整上游测试；本机权限暂不允许符号链接测试时可传入 `-SkipUpstreamTests`，但必须先在 Linux 或具备符号链接权限的环境补跑 `npm test`。目标产物为 `windows\dist-installer\MicrosoftRewardsAssistant-Setup-v4.3.5.exe`。记录 SHA-256，安装包归档可使用 Inno Unpacker 做逐文件完整性检查，解包后的托盘应返回 `4.3.5`、`application: "windows-scheduler"`，并成功启动内置 Chromium。沿用 4.3.4 时序迁移标记，不重置用户后续间隔编辑。

`benchmark:api` 使用 100 个模拟账号、20 次历史记录，先断言优化前后响应相等，再比较中位数。一次 Windows x64 测量约为 22.8ms → 0.39ms；结果随硬件变化，不代表真实账号任务的运行时长。SSE 在线时每 5 秒只请求 `/points`；断线时恢复 `/status` 兜底。刷新控制器保证单个视图无并行刷新，并在退出或路由切换时取消请求和计时器。

2026-11-19 已实际检查账号管理中的“保存登录会话”入口与登录交互流程，实测部分每日/推广/阅读活动入账。该检查未覆盖完整面板视觉验收、通知送达或全部活动。上线验收仍需按功能范围检查各页面、登录/退出、窄屏布局、弹窗 Tab/Escape/焦点恢复、SSE 重连、快速路由切换和错误重试。详细范围见 [本次更新说明](RELEASE_NOTES_20261119.md)。

## 积分与独立登录开发契约

- 多选使用 `accountIndexes`，失败补跑使用 `retryFailed: true`，与单账号、排除账号筛选互斥。补跑从最新非 login 的持久记录按邮箱匹配，保持当前配置顺序，不依赖旧槽位编号；API 返回 `selectedAccounts`。筛选运行不读写全局当天完成标记。
- 启动前向进程管理器登记完整名单，保留已成功账号，退出时区分失败与未开始。未执行账号不计运行次数或覆盖余额。worker 逐账号上报统计、主进程按邮箱更新，退出监听先于启动注册；账号失败须反映在退出码和本次通知摘要中。回归覆盖进程中断、worker 提前退出、API 重载、多选及补跑。
- 运行记录在子进程结束后结算并持久化；实时日志与未结算状态仍在内存中。不要把账号补跑描述成活动内部续跑，也不要声称已实现自动补发通知。
- `getDashboardData()` 顺序为区域 Flyout HTTP → 浏览器 `page.request` → 旧 Rewards API → 未核实本地对象。旧接口同账号失败后不反复请求；DOM/React 仅属于独立的余额探测路径。CN 使用 `cn.bing.com`，其他地区使用 `www.bing.com`。
- 保留 `dataQuality` 的余额/搜索/活动标记及汇总的 `balanceVerified`；未知配额不算已完成，未知起止余额不结算成功收益。每账号重置余额、活动上下文与降级状态。
- DEBUG 响应不累计收益，阅读/搜索累计汇总与 INFO 增量不得重复计数。搜索额度变化及签到 HTTP 成功需与余额入账分开验证。
- 日志文件追加本地 `YYYY-MM-DD HH:mm:ss.SSS`，摘要用本地秒级时间；日期日志保留 90 天。示例 `debugLogs=true`、缺省回退 `false`，保留既有开关及过滤规则，不输出通知凭据或响应敏感正文。
- humanize 新安装及缺省段/开关默认开启，显式 `false`、空静默数组和自定义范围保留。默认工作日 12:00～14:30（进程本地时区）静默、搜索 85%～100%、阅读 7～10 篇、当天去重关闭；滚动/点击独立。既有服务器从明确关闭改为开启属于另行配置变更，核对环境覆盖后验收。
- `POST /accounts/:index/login` 只登录一个配置账号；`platform` 为 `mobile`、`desktop`、`both`（默认手机先行）。两端保存前都需核实上游余额和搜索额度。失败不保存未验证会话，关闭浏览器时不覆盖旧会话。
- 登录状态避免仅凭域名判定成功，使用共享会话 Flyout 核实，未认证 `/about` 重新进入区域认证。网络导航有限重试并保留错误，认证请求日志仅含域名/错误码，按运行去重并清理监听器。回归覆盖公开介绍页、有效旧会话、网络错误恢复和失败不保存。
- 维护运行在日志前标记 `mode: "login"`，跳过活动上下文初始化、任务、App 令牌、每日/静默时间规则和任务通知；成功或失败均退出并释放锁。`/history` 保留维护记录，积分历史和账号战绩排除它们。

修改这些行为时更新对应核心/API/WebUI 合约测试，并同步 [更新日志](CHANGELOG.md)、README、API 文档和代理指导文件。纯文档修订检查格式、链接和源码一致性；代码回归检查按受影响路径运行，测试通过数以目标提交实际记录为准。

## 本地 WebUI 演示

```bash
npm run preview
```

默认地址 `http://127.0.0.1:4310`，演示登录为 `admin` / `Preview2026!`。仅用于本机预览。启动器复制当前面板和 API 到临时目录，生成演示账号、积分历史及配置；启停只调用有限的本地 mock，不调用 Rewards 或真实代理。账号、配置和调度可编辑；演示调度通过与生产相同的校验保存到临时目录，不调用宿主机 crontab，也不自动执行任务。生产 Docker 中调度保存会应用到受监督的 cron。所有编辑仅作用于本次演示数据，退出预览会清理临时目录。不要在演示页面输入真实账号凭据。

## PushPlus 通知与兑换预测

打开“通知”页面，填写 PushPlus Token、标题及可选模板/渠道，启用后保存；配置在下一次机器人进程启动时加载。Token 留空保留旧值，明确勾选清除才删除；保存与摘要预览不会发送消息。若 Docker 设置了 `CONFIG_PUSHPLUS_*`，容器重启时仍会重新应用这些环境覆盖值。

兑换目标名称可编辑，默认面值为 100 元，实际所需积分需从 Rewards 兑换页面填写；不按人民币面值推算积分。每个账号独立显示余额、本次/最近运行获得、剩余积分和预计天数。日均使用最近最多 7 个完整自然日，排除今天；从首次有效观测起，窗口内缺失日期计 0，同一天多次运行先求和。至少 3 个完整观测日且日均大于 0 才估计，天数向上取整；已达到目标显示 0 天。未设置门槛、余额未知或样本不足都会明确提示。预测不是兑换承诺，库存和门槛仍以 Rewards 页面为准。

历史读取 `config/points-history.jsonl` 及 `.1`，由 API 管理的积分任务结束时记录；仅登录维护不写入该历史，也不计入账号战绩或预测样本。直接运行 `npm start` 不负责持久化此历史；缺少有效历史时通知仍显示已核实余额和本次收益，但预测显示数据不足。当前运行收益只用于当前余额和本次获得，不进入尚未结束的当天日均。

`GET /notifications/preview` 需要登录，返回保存配置对应的摘要与预测，永不发送通知。预览账号及积分为模拟数据，不会联系 PushPlus；真实发送仍使用现有单进程/集群主进程的运行结束摘要位置。PushPlus 仅将 HTTP 成功且 JSON `code` 为数字 `200` 视为接受请求，失败会记录安全错误；接受请求也不保证用户已读。

调度 PUT/PATCH 在应用失败时恢复旧文件并尝试恢复原 cron，回滚失败会附带报错。Windows 原生 API 没有 Linux cron，真实定时运行请使用 Linux Docker；本地演示可以保存验证交互。

## 阶段耗时与依赖检查

设置 `MRS_PERFORMANCE=true` 后追加 `PERF` 计时日志。仅输出静态阶段名、耗时、计数和错误标记，不包含账号、URL、搜索词或错误正文。默认关闭，不改变重试、任务顺序或间隔。构建后可执行 `npm run test:performance` 验证计时器语义。

针对依赖漏洞升级 `zod`、`fast-xml-parser`、`adm-zip` 及兼容工具链补丁。`4.3.3` 的 `npm audit --omit=dev` 为 0；完整开发依赖图当前仍有 2 个可修复告警（`eslint` 链路的 `cross-spawn` critical 和 `minimatch` low），不进入运行时镜像。后续应升级开发依赖并重新执行审计与回归。

## 双架构自检

分别在对应原生架构主机执行（`ARCH` 为 `amd64` 或 `arm64`）：

```bash
ARCH=amd64
docker buildx build --platform linux/$ARCH -f Dockerfile --load -t mrs-check:local .
docker run --rm --init --network none --shm-size=256m --entrypoint node \
  -e EXPECTED_ARCH=$ARCH mrs-check:local scripts/tests/platform-smoke.mjs
```

中国网络源使用 `-f Dockerfile.cn` 重复验证。跨架构本地构建需要 QEMU；发布前仍以 CI 原生架构结果为准。GitHub ARM runner 的可用性取决于仓库及账户类型；没有对应 runner 时配置受信任的 ARM64 自托管 runner。

## 面板迭代边界

- `accounts.js` 的 `formatProxyAddress()` 统一显示协议、主机和有效端口，覆盖旧裸 IP、URL 内端口、独立端口覆盖及 IPv6。标签与悬停文本都移除凭据及路径参数。
- `proxyTester.js` 按顺序尝试 HTTPS IP 回显并保留旧回显备用；CONNECT/TLS 断开、认证、响应中断及超时均通过请求返回。超时需取消尚未分配给 HTTP 请求的 Socket。全部回显失败后同代理 Bing HTTPS 成功返回 `connected: true` 和 `IP_ECHO_UNAVAILABLE`。
- 代理回归执行 `node --test scripts/api/proxyTester.test.js scripts/api/server.test.js scripts/api/web/ui.test.js`，包含真实 API 重复握手失败、公开合成证书及仅回环代理。实际供应商验证单独记录协议、认证、有效回显及 Bing 响应。
- `scripts/api/web/app.js`：登录、SSE、导航和布局。
- `dashboard.js` + `refresh.js`：总览展示、请求生命周期与轮询。
- `accounts.js`、`points.js`、`logs.js`、`settings.js`：功能视图。
- `ui.js`：DOM、API、格式化公共工具。
- 新浏览器模块必须加入 `server.js` 的静态资源白名单；测试文件不应对外提供。
- 保持现有端点、响应和 SSE 事件格式；修改协议时先扩展 HTTP 合约测试。
- 账号凭据、配置文件和会话文件不得作为测试 fixture 或发布产物。

## 升级与回滚

1. 停止活动任务及容器，在安全位置备份 `.env`、`config/`、`sessions/`，并按升级指南导出旧容器根目录的活动配置。备份含敏感数据，应限制访问。
2. 记录当前源码版本和镜像 ID。使用新版本执行上述构建、测试、lint、格式与双架构检查。
3. 检查 `compose.override.yaml`：默认随 Compose 自动加载，要求 `.env` 配置 `API_TOKEN`；浏览器登录还需要 `DASHBOARD_PASSWORD`。可以用 `docker compose config --quiet` 检查插值，避免把完整配置输出到日志。
4. 执行 `docker compose up -d --build`。默认 `RUN_ON_START=false` 且初始计划为空，先手动检查；已持久化的 `schedule.json` 仍优先，请在维护前停用已有调度。
5. 检查健康状态、静态模块加载与登录，并确认账号/历史/配置数据保留。Web 文件改变后刷新页面；在账号管理使用“保存登录会话”验证认证及上游余额/额度读取，确认只选择该账号、每端保存并退出，积分历史不新增维护记录。普通积分任务另行验证。
   代理相关更新后按 `Ctrl + F5` 刷新，核对完整地址与悬停文本，分别检查有效出口 IP、IP 查询不可用及连接失败三种结果，详见 [当前更新说明](RELEASE_NOTES_20261208.md)。
6. 回滚时使用此前记录的源码和镜像；如新版本更改了持久化格式，先停服务，再恢复相匹配的备份。2026-11-21 新增 `config/run-history.json`，旧版可忽略它，勿删除新统计文件。

配置的原子写入共用 `scripts/atomicFile.cjs`，先解析真实路径再替换，禁止直接 rename 覆盖 Docker 符号链接。`runHistory.js` 将最近记录和独立账号累计统计写入一个快照；任务水位及同时间运行标识防止旧 JSONL 导入、备份恢复重复计数。积分报表仍单独按时间查询和轮转。修改这些逻辑时运行 `persistence.test.js` 与 HTTP 连续重启测试，验证小记录上限、历史轮转、登录隔离、备份损坏及设置保留；不要用生产账号或通知作为测试数据。

发布工作流只在 `V4-china` 上发布，目标是等待完整验证后才构建并推送双架构中国版镜像。当前 fork 的 Actions 因使用规模被暂停，云端工作流无法执行；推送源码不等于 CI 已通过。重新启用后必须对目标提交补跑 `amd64`/`arm64` × `Dockerfile`/`Dockerfile.cn` 四个原生容器任务，并核对镜像 digest 与 OCI revision。`4.3.3` 起版本恢复为有效 `major.minor.patch`；修复或发布中断后的重发应提升版本，不能把当前源码关联到已有旧镜像。
