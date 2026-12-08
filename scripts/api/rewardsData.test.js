import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import ts from 'typescript'
import { applyLogToRunState, createRunState, parseLogLine } from './logParser.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
function load(file, dependencies = {}, transform = source => source, globals = {}) {
    const filename = path.join(root, file)
    const code = ts.transpileModule(transform(fs.readFileSync(filename, 'utf8')), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
    }).outputText
    const exports = {}
    const nativeRequire = createRequire(filename)
    vm.runInNewContext(code, {
        exports,
        URL,
        Date,
        Number,
        Map,
        Set,
        AbortController,
        setTimeout,
        clearTimeout,
        require: name => (Object.hasOwn(dependencies, name) ? dependencies[name] : nativeRequire(name)),
        ...globals
    })
    return exports
}
const flyout = load('src/browser/FlyoutDashboard.ts')
const { URLs } = load('src/constants/urls.ts')
const sessionStore = { loadSession: () => null, saveStorageState: () => assert.fail('test must not write sessions') }
const BrowserFunc = load('src/browser/BrowserFunc.ts', {
    '../constants/urls': { URLs },
    '../constants/userAgents': {},
    '../util/SessionStore': sessionStore,
    '../util/Utils': { isBrowserClosedError: () => false },
    './FlyoutDashboard': flyout
}).default
const { SearchProgress } = load('src/functions/activities/search/SearchProgress.ts')
const logger = { info() {}, warn() {}, debug() {}, error() {} }
const observer = { measure: (_stage, fn) => fn(), measureSync: (_stage, fn) => fn() }
function payload(balance = 18722) {
    return {
        isError: false,
        userInfo: { isRewardsUser: true, balance, profile: { attributes: { country: 'CN' } } },
        flyoutResult: {
            userStatus: {
                isRewardsUser: true,
                availablePoints: balance,
                counters: { PCSearch: [{ pointProgress: 0, pointProgressMax: 60 }] }
            },
            morePromotions: []
        }
    }
}
function bot() {
    return {
        isMobile: false,
        currentAccountEmail: null,
        logger,
        performance: observer,
        cookies: { desktop: [], mobile: [] },
        fingerprint: { headers: {} },
        accessToken: '',
        userData: { currentPoints: 0, initialPoints: 0, geoLocale: 'CN' },
        utils: { getFormattedDate: () => '11/19/2026' }
    }
}

test('regional Flyout request carries CN host cookies and restores the 60-point search quota', async () => {
    const b = bot()
    const cookie = (domain, name) => ({ domain, name, value: 'test', expires: -1, path: '/', secure: true })
    b.cookies.desktop = [
        cookie('.bing.com', 'shared'),
        cookie('cn.bing.com', 'cnAuth'),
        cookie('www.bing.com', 'wwwOnly')
    ]
    const requests = []
    b.http = {
        request: async request => {
            requests.push(request)
            return { data: payload(), headers: {} }
        }
    }
    const f = new BrowserFunc(b)
    b.browser = { func: f }
    const dashboard = await f.getDashboardData()
    assert.equal(requests.length, 1, 'valid Flyout must avoid the deprecated API')
    assert.equal(new URL(requests[0].url).hostname, 'cn.bing.com')
    assert.match(requests[0].headers.Cookie, /cnAuth=test/)
    assert.doesNotMatch(requests[0].headers.Cookie, /wwwOnly/)
    assert.equal(dashboard.dashboard.userStatus.availablePoints, 18722)
    const quotas = new SearchProgress(b).calculateQuotas(dashboard.dashboard.userStatus.counters)
    assert.equal(quotas.desktop.remaining, 60)
    b.userData.geoLocale = 'US'
    await f.getDashboardData()
    assert.equal(new URL(requests[1].url).hostname, 'www.bing.com')
})

test('anonymous Flyout and missing balance never become a verified zero balance', () => {
    const anonymous = payload(0)
    anonymous.userInfo.isRewardsUser = false
    anonymous.flyoutResult.userStatus.isRewardsUser = false
    assert.throws(() => flyout.mapFlyoutToDashboard(anonymous), /missing Rewards account data/)
    const missing = payload(null)
    const mapped = flyout.mapFlyoutToDashboard(missing)
    assert.equal(mapped.dataQuality.balance, false)
    const noQuota = payload()
    noQuota.flyoutResult.userStatus.counters = {}
    assert.equal(flyout.mapFlyoutToDashboard(noQuota).dataQuality.search, false)
    assert.equal(flyout.mapFlyoutToDashboard(payload(0)).dataQuality.balance, true)
})

test('local fallback cannot mark search quotas complete or suppress the live balance fallback', async () => {
    const b = bot(),
        f = new BrowserFunc(b)
    b.browser = { func: f }
    f.getDashboardData = async () => f.createFallbackDashboardData()
    let probes = 0
    f.getPointsFromBrowserPage = async () => {
        probes++
        return 18722
    }
    assert.equal(await f.getCurrentPoints(), 18722)
    assert.equal(probes, 1)
    const summary = await f.getAllAccountPoints()
    assert.equal(summary.availablePoints, 18722)
    assert.equal(summary.balanceVerified, true)
    await assert.rejects(new SearchProgress(b).getCounters(), /搜索额度数据不可用/)
    f.getPointsFromBrowserPage = async () => null
    assert.equal((await f.getAllAccountPoints()).balanceVerified, false)
})

test('browser transport uses its cookie jar when direct Flyout transport returns anonymous data', async () => {
    const b = bot(),
        f = new BrowserFunc(b)
    let direct = 0,
        browser = 0
    b.http = {
        request: async () => {
            direct++
            const d = payload()
            d.userInfo.isRewardsUser = false
            return { data: d, headers: {} }
        }
    }
    b.mainDesktopPage = {
        isClosed: () => false,
        request: {
            get: async url => {
                browser++
                assert.equal(new URL(url).hostname, 'cn.bing.com')
                return { ok: () => true, json: async () => payload() }
            }
        }
    }
    assert.equal((await f.getDashboardData()).dashboard.userStatus.availablePoints, 18722)
    assert.equal(direct, 1)
    assert.equal(browser, 1)
})

test('local fallback does not mark daily tasks or promotions complete', async () => {
    class BaseActivity {
        constructor(bot) {
            this.bot = bot
        }
    }
    const dependencies = { '../BaseActivity': { BaseActivity }, './PromotionActivityRunner': {} }
    for (const [file, name] of [
        ['DailySet', 'DailySet'],
        ['MorePromotions', 'MorePromotions']
    ]) {
        const Activity = load(`src/functions/activities/rewards/${file}.ts`, dependencies)[name]
        const b = bot(),
            f = new BrowserFunc(b)
        await assert.rejects(new Activity(b).run(f.createFallbackDashboardData()), /数据不可用/)
    }
})

class Dummy {}
const placeholder = new Proxy({ __esModule: true, default: Dummy }, { get: (object, key) => object[key] ?? Dummy })
const indexSource = fs.readFileSync(path.join(root, 'src/index.ts'), 'utf8')
const imports = [...indexSource.matchAll(/from '([^']+)'/g)].map(match => match[1])
const indexDeps = Object.fromEntries(imports.filter(name => !name.startsWith('node:')).map(name => [name, placeholder]))
indexDeps['./logging/Logger'] = { Logger: Dummy, formatLocalTimestamp: () => '2026-12-03 10:00:00' }
indexDeps.cluster = { isPrimary: true }
indexDeps['./util/Locale'] = {
    normalizeCountry: country => country,
    resolveAccountLocale: () => ({ country: 'CN', locale: 'zh-CN' })
}
const { MicrosoftRewardsBot } = load('src/index.ts', indexDeps, source =>
    source.slice(0, source.lastIndexOf('\nmain().catch'))
)
function runner() {
    const values = bot()
    delete values.isMobile
    delete values.currentAccountEmail
    delete values.fingerprint
    const b = Object.assign(Object.create(MicrosoftRewardsBot.prototype), values)
    b.config = { experimental: {}, workers: {}, searchSettings: {} }
    b.accountLocale = { country: 'CN' }
    const page = { isClosed: () => false }
    b.browserFactory = {
        createBrowser: async () => ({
            context: { newPage: async () => page, cookies: async () => [] },
            fingerprint: {}
        })
    }
    b.login = { login: async () => {} }
    b.http = { setDefaultHeaders() {} }
    b.searchManager = { getSearchPoints: async () => ({ doMobile: false, doDesktop: false }) }
    const dashboard = flyout.mapFlyoutToDashboard(payload())
    b.browser = {
        func: {
            resetAccountState() {},
            checkpointActiveSession: async () => {},
            closeBrowser: async () => {},
            getDashboardData: async () => dashboard,
            getAllAccountPoints: async () => ({ balanceVerified: true, availablePoints: 18722 }),
            getBrowserEarnablePoints: async () => ({ desktopSearchPoints: 60, mobileSearchPoints: 0 }),
            formatPointsSummary: () => ''
        }
    }
    return b
}
const account = { email: 'account@example.test', geoLocale: 'CN' }

test('completed activity stages skip their gap while an executed stage keeps its gap in both modes', async () => {
    for (const apiMode of [false, true]) {
        const b = runner()
        b.config.experimental.apiSearch = apiMode
        b.config.activities = { searchOnBing: false }
        b.config.workers = { doDailySet: true, doMorePromotions: true }
        const events = []
        b.activities = {
            doDailySet: async () => {
                events.push('completed')
                return false
            },
            doMorePromotions: async () => {
                events.push('submitted')
                return true
            }
        }
        b.gapBetweenWorkers = async () => events.push('gap')
        await b.runAccount(account)
        assert.deepEqual(events, ['completed', 'submitted', 'gap'])
    }
})

test('check-in failure retains later activities and verified gains in both modes', async () => {
    for (const apiMode of [false, true]) {
        const b = runner()
        b.config.experimental.apiSearch = apiMode
        b.config.activities = { searchOnBing: false }
        b.config.workers = { doDailyCheckIn: true, doReadToEarn: true }
        b.login.getAppAccessToken = async () => 'synthetic-token'
        b.browser.func.getAppDashboardData = async () => ({ response: { promotions: [] } })
        b.browser.func.getAppEarnablePoints = async () => ({ readToEarn: 30, checkIn: 5, totalEarnablePoints: 35 })
        let balanceReads = 0
        b.browser.func.getAllAccountPoints = async () => ({
            balanceVerified: true,
            availablePoints: balanceReads++ ? 18725 : 18722
        })
        const events = []
        b.activities = {
            doDailyCheckIn: async () => {
                events.push('check-in')
                throw new Error('check-in ECONNRESET')
            },
            doReadToEarn: async () => {
                events.push('read')
                return true
            }
        }
        b.gapBetweenWorkers = async () => events.push('gap')
        const result = await b.runAccount(account)
        assert.match(result.error, /check-in ECONNRESET/)
        assert.equal(result.collectedPoints, 3)
        assert.deepEqual(events, ['check-in', 'gap', 'read', 'gap'])
    }
})

test('partial activity failure reaches account results and summary without losing verified earnings', async () => {
    const b = runner()
    b.config.clusters = 2
    b.utils.getEmailUsername = email => email.split('@')[0]
    b.waitBeforeNextAccount = async () => {}
    b.Main = async () => ({ initialPoints: 100, finalPoints: 110, collectedPoints: 10, error: '签到未确认到账' })
    const state = createRunState()
    const receive = (level, platform, title, message) => {
        const entry = parseLogLine(`[12/8/2026, 10:00:00 AM] [account] [${level}] MAIN [${title}] ${message}`)
        applyLogToRunState(state, entry)
    }
    b.logger = {
        ...logger,
        info: (...args) => receive('INFO', ...args),
        error: (...args) => receive('ERROR', ...args)
    }
    const stats = await b.runTasks([account], Date.now())
    assert.equal(stats[0].success, false)
    assert.equal(stats[0].collectedPoints, 10)
    assert.equal(stats[0].balanceVerified, true)
    assert.match(stats[0].error, /签到未确认到账/)
    assert.match(b.buildSummaryMessage(stats, Date.now(), false), /状态: 异常/)
    assert.equal(state.accounts[account.email].success, false)
    assert.equal(state.accounts[account.email].collectedPoints, 10)
})

test('PushPlus forecast uses verified earnings from a partially failed account and ignores unknown placeholders', async () => {
    const nativeRequire = createRequire(import.meta.url)
    const forecast = nativeRequire('../rewardForecast.cjs')
    const now = '2026-12-08T02:00:00Z'
    const stats = [
        {
            email: 'partial@example.test',
            success: false,
            balanceVerified: true,
            initialPoints: 100,
            finalPoints: 110,
            collectedPoints: 10,
            duration: 1,
            error: '签到失败'
        },
        {
            email: 'unknown@example.test',
            success: false,
            balanceVerified: false,
            initialPoints: 0,
            finalPoints: 0,
            collectedPoints: 0,
            duration: 1,
            error: '余额未知'
        }
    ]
    const history = [
        {
            startedAt: '2026-12-07T01:00:00Z',
            endedAt: '2026-12-07T02:00:00Z',
            accounts: [
                { email: stats[0].email, balance: 100, collected: 3 },
                { email: stats[1].email, balance: 80, collected: 2 }
            ]
        }
    ]
    let report
    let sent
    const { MicrosoftRewardsBot: Bot } = load(
        'src/index.ts',
        {
            ...indexDeps,
            './util/Load': { getDataRoot: () => root },
            '../scripts/forecastHistory.cjs': { readForecastHistory: () => history },
            '../scripts/rewardForecast.cjs': {
                ...forecast,
                buildRewardForecast: options => {
                    report = forecast.buildRewardForecast({ ...options, now })
                    return report
                }
            },
            './logging/PushPlus': {
                sendPushPlus: async (_config, content) => {
                    sent = content
                }
            }
        },
        source => source.slice(0, source.lastIndexOf('\nmain().catch'))
    )
    const b = Object.create(Bot.prototype)
    b.config = {
        webhook: { pushplus: { enabled: true, token: 'synthetic-token' } },
        rewardGoal: { name: 'Test goal', faceValue: 1, targetPoints: 110 }
    }
    b.logger = logger
    await b.sendPushPlusSummary(stats, Date.parse(now), false)
    assert.equal(report.accounts[0].balance, 110)
    assert.equal(report.accounts[0].currentRunEarned, 10)
    assert.equal(report.accounts[0].remainingPoints, 0)
    assert.equal(report.accounts[1].balance, 80)
    assert.equal(report.accounts[1].currentRunEarned, 2)
    assert.match(sent, /状态: 异常/)
})

test('missing bonus action avoids the pre-claim interval', async () => {
    const b = runner()
    b.config.workers.doClaimBonusPoints = true
    b.activities = { doClaimBonusPoints: () => assert.fail('missing action must not submit a claim') }
    b.gapBetweenWorkers = () => assert.fail('missing action must not require a claim interval')
    await b.runAccount(account)
})

test('app check-in estimate ignores refresh timestamps and includes the seventh day', async () => {
    const b = bot()
    b.accessToken = 'synthetic-token'
    const attrs = {
        offerid: 'Gamification_Sapphire_DailyCheckIn',
        type: 'checkin',
        progress: '0',
        complete: 'false',
        last_updated: new Date().toISOString(),
        day_1_points: '5',
        day_7_points: '50'
    }
    b.http = { request: async () => ({ data: { response: { promotions: [{ attributes: attrs }] } } }) }
    const f = new BrowserFunc(b)
    assert.equal((await f.getAppEarnablePoints()).checkIn, 5)
    attrs.progress = '6'
    assert.equal((await f.getAppEarnablePoints()).checkIn, 50)
    attrs.complete = 'true'
    assert.equal((await f.getAppEarnablePoints()).checkIn, 0)
})

test('selected runs neither inherit nor write the global all-accounts daily completion marker', () => {
    let writes = 0
    const humanize = load(
        'src/util/Humanize.ts',
        {
            'node:fs': { readFileSync: () => '2026-12-03', mkdirSync() {}, writeFileSync: () => writes++ },
            './ConfigSync': { getProjectRoot: () => root }
        },
        source => source,
        {
            process: { env: { ACCOUNTS_FILTERED: 'true' } }
        }
    )
    humanize.configureHumanize({ config: { humanize: { enabled: true, skipWhenCompletedToday: true } } })
    assert.equal(humanize.shouldSkipRunToday(), false)
    humanize.markRunSucceeded()
    assert.equal(writes, 0)
})

test('one failed account does not discard earlier results or prevent later accounts from running', async () => {
    const b = runner()
    b.config.clusters = 2 // Return worker results without exiting the test process or sending notifications.
    b.utils.getEmailUsername = email => email.split('@')[0]
    b.waitBeforeNextAccount = async () => {}
    const lines = []
    b.logger = {
        ...logger,
        info: (_platform, title, message) => lines.push({ title, message }),
        warn: (_platform, title, message) => lines.push({ title, message }),
        error: (_platform, title, message) => lines.push({ title, message })
    }
    const accounts = ['ok', 'failed', 'skipped', 'later'].map(name => ({
        email: `${name}@example.test`,
        geoLocale: 'CN'
    }))
    b.Main = async current => {
        if (current.email.startsWith('failed')) throw new Error('login verification failed')
        return {
            initialPoints: 100,
            finalPoints: 112,
            collectedPoints: 12,
            skippedForBotWarning: current.email.startsWith('skipped')
        }
    }
    const stats = await b.runTasks(accounts, Date.now())
    assert.equal(stats.length, 4)
    assert.deepEqual(
        Array.from(stats, stat => stat.success),
        [true, false, false, true]
    )
    assert.equal(stats[0].collectedPoints, 12)
    assert.equal(stats[3].collectedPoints, 12)
    assert.ok(lines.some(line => line.title === 'ACCOUNT-ERROR' && line.message.includes('failed@example.test')))
    assert.ok(lines.some(line => line.title === 'ACCOUNT-SKIP' && line.message.includes('skipped@example.test')))
    const content = b.buildSummaryMessage(stats, Date.now(), false)
    assert.match(content, /状态: 异常/)
    assert.match(content, /成功: 2 \| 失败\/未完成: 2/)
    assert.match(content, /总收集积分: \+24/)
    for (const current of accounts) assert.ok(content.includes(current.email))
})

test('cluster summary deduplicates per-account checkpoints and preserves successes when a worker crashes', async () => {
    for (const crashed of [false, true]) {
        const worker = new EventEmitter()
        worker.process = { pid: 123 }
        worker.send = () => {}
        const cluster = new EventEmitter()
        cluster.isPrimary = true
        cluster.fork = () => worker
        let finish
        const exited = new Promise(resolve => {
            finish = resolve
        })
        const deps = { ...indexDeps, cluster }
        const noEffects = new Proxy({}, { get: () => async () => {} })
        for (const name of [
            './logging/Discord',
            './logging/Ntfy',
            './logging/Telegram',
            './logging/PushPlus',
            './logging/ServerChan',
            './logging/ClawBot',
            './util/SessionStore'
        ])
            deps[name] = noEffects
        const { MicrosoftRewardsBot: Bot } = load(
            'src/index.ts',
            deps,
            source => source.slice(0, source.lastIndexOf('\nmain().catch')),
            { process: { pid: 1, exit: finish } }
        )
        const b = Object.create(Bot.prototype)
        b.accounts = ['ok', 'failed', ...(crashed ? ['waiting'] : [])].map(name => ({ email: `${name}@example.test` }))
        b.config = { clusters: 2, webhook: {} }
        b.utils = { chunkArray: accounts => [accounts] }
        b.logger = logger
        b.exitedWorkers = []
        b.finishOverall = () => {}
        let summary
        b.sendPushPlusSummary = async (stats, _time, failed) => {
            summary = { stats, failed }
        }
        b.sendServerChanSummary = b.sendClawBotSummary = async () => {}
        await b.runMaster(Date.now())
        const success = {
            email: b.accounts[0].email,
            collectedPoints: 12,
            initialPoints: 100,
            finalPoints: 112,
            success: true,
            duration: 1
        }
        worker.emit('message', { __stats: [success] })
        if (!crashed)
            worker.emit('message', {
                __stats: [
                    success,
                    {
                        ...success,
                        email: b.accounts[1].email,
                        collectedPoints: 0,
                        success: false,
                        error: 'login failed'
                    }
                ]
            })
        cluster.emit('exit', worker, crashed ? 1 : 0, null)
        assert.equal(await exited, 1)
        assert.equal(summary.failed, true)
        assert.equal(summary.stats.length, b.accounts.length)
        assert.equal(summary.stats[0].collectedPoints, 12)
        assert.equal(summary.stats[0].success, true)
        assert.ok(summary.stats.slice(1).every(stat => !stat.success))
        if (crashed) assert.match(summary.stats[2].error, /未完成/)
    }
})

test('cluster observes a worker exit during the delay before launching the next worker', async () => {
    const cluster = new EventEmitter()
    cluster.isPrimary = true
    const workers = []
    cluster.fork = () => {
        const worker = new EventEmitter()
        worker.process = { pid: workers.length + 100 }
        worker.send = () => {}
        workers.push(worker)
        return worker
    }
    let finish
    const exited = new Promise(resolve => {
        finish = resolve
    })
    const deps = { ...indexDeps, cluster }
    const noEffects = new Proxy({}, { get: () => async () => {} })
    for (const name of [
        './logging/Discord',
        './logging/Ntfy',
        './logging/Telegram',
        './logging/PushPlus',
        './logging/ServerChan',
        './logging/ClawBot',
        './util/SessionStore'
    ])
        deps[name] = noEffects
    const { MicrosoftRewardsBot: Bot } = load(
        'src/index.ts',
        deps,
        source => source.slice(0, source.lastIndexOf('\nmain().catch')),
        { process: { pid: 1, exit: finish } }
    )
    const b = Object.create(Bot.prototype)
    b.accounts = [{ email: 'first@example.test' }, { email: 'second@example.test' }]
    b.config = { clusters: 2, webhook: {} }
    b.utils = { chunkArray: accounts => accounts.map(account => [account]) }
    b.logger = logger
    b.exitedWorkers = []
    b.finishOverall = () => {}
    b.waitBeforeNextAccount = async () => {
        assert.equal(cluster.listenerCount('exit'), 1)
        cluster.emit('exit', workers[0], 1, null)
    }
    let summaries = 0
    b.sendPushPlusSummary = async () => {
        summaries++
    }
    b.sendServerChanSummary = b.sendClawBotSummary = async () => {}
    await b.runMaster(Date.now())
    assert.equal(b.activeWorkers, 1)
    assert.equal(summaries, 0)
    cluster.emit('exit', workers[1], 1, null)
    assert.equal(await exited, 1)
    assert.equal(summaries, 1)
})

test('login maintenance saves only requested platforms without executing rewards workers', async () => {
    for (const platform of ['mobile', 'desktop', 'both']) {
        const b = runner()
        b.utils.getEmailUsername = () => 'account'
        b.activities = new Proxy({}, { get: () => () => assert.fail('login must not execute rewards activities') })
        const loggedIn = [],
            closed = []
        b.login.login = async (_page, _account, requireVerifiedSession) => {
            assert.equal(requireVerifiedSession, true, 'maintenance must require upstream validation')
            loggedIn.push(b.isMobile ? 'mobile' : 'desktop')
        }
        b.login.getAppAccessToken = () => assert.fail('login does not request app activity tokens')
        b.browser.func.checkpointActiveSession = async () => true
        b.browser.func.closeBrowser = async (_context, email, persist) => closed.push({ email, persist })
        await b.saveLoginOnly(account, platform)
        assert.deepEqual(loggedIn, platform === 'both' ? ['mobile', 'desktop'] : [platform])
        assert.equal(closed.length, loggedIn.length)
        assert.ok(closed.every(item => item.email === account.email && item.persist))
    }
})

test('failed maintenance login closes its browser without replacing a saved session', async () => {
    const b = runner()
    b.utils.getEmailUsername = () => 'account'
    b.login.login = async () => {
        throw new Error('verification failed')
    }
    const persisted = []
    b.browser.func.closeBrowser = async (_context, _email, persist) => persisted.push(persist)
    b.browser.func.checkpointActiveSession = async () => assert.fail('must not checkpoint a failed login')
    await assert.rejects(b.saveLoginOnly(account, 'both'), /verification failed/)
    assert.deepEqual(persisted, [false])
})

test('maintenance login reports a failed database save and never reports completion', async () => {
    const b = runner()
    b.utils.getEmailUsername = () => 'account'
    b.browser.func.checkpointActiveSession = async () => false
    const titles = []
    b.logger = { ...logger, info: (_platform, title) => titles.push(title) }
    await assert.rejects(b.saveLoginOnly(account, 'desktop'), /会话保存失败/)
    assert.ok(!titles.includes('LOGIN-ONLY-END'))
})

const loginSource = fs.readFileSync(path.join(root, 'src/browser/auth/Login.ts'), 'utf8')
const loginImports = [...loginSource.matchAll(/from '([^']+)'/g)].map(match => match[1])
const loginDeps = Object.fromEntries(loginImports.map(name => [name, placeholder]))
loginDeps['../../constants/urls'] = { URLs, REWARDS_BASE_URL: 'https://rewards.bing.com' }
loginDeps['../FlyoutDashboard'] = flyout
loginDeps['../MediaBlocker'] = { configureMediaBlocking: async () => {}, suspendMediaBlocking() {} }
loginDeps['../../util/SessionStore'] = sessionStore
const { Login } = load('src/browser/auth/Login.ts', loginDeps)

test('login accepts success on the first or final allowed check and still requires final verification', async () => {
    for (const successAt of [1, 25]) {
        const b = bot()
        b.utils.wait = async () => {}
        b.browser = { utils: { reloadBadPage: async () => {}, disableFido: async () => {} } }
        const login = new Login(b)
        let checks = 0
        let finalized = 0
        let listening = false
        const page = {
            on: () => {
                listening = true
            },
            off: () => {
                listening = false
            },
            context: () => ({}),
            isClosed: () => false
        }
        login.navigateLoginPage = async () => true
        login.detectCurrentState = async () => (++checks === successAt ? 'LOGGED_IN' : 'UNKNOWN')
        login.handleState = async () => true
        login.finalizeLogin = async (receivedPage, receivedAccount, requireVerifiedSession) => {
            assert.equal(receivedPage, page)
            assert.equal(receivedAccount, account)
            assert.equal(requireVerifiedSession, true)
            finalized++
        }
        await login.login(page, account, true)
        assert.equal(checks, successAt)
        assert.equal(finalized, 1)
        assert.equal(listening, false)
    }
})

test('login timeout reports the final state and safe page location without saving or retaining listeners', async () => {
    const b = bot()
    b.utils.wait = async () => {}
    b.browser = { utils: { reloadBadPage: async () => {}, disableFido: async () => {} } }
    const login = new Login(b)
    let checks = 0
    let listening = false
    const page = {
        on: () => {
            listening = true
        },
        off: () => {
            listening = false
        },
        context: () => ({}),
        isClosed: () => false,
        url: () => 'https://user:password@login.live.com/oauth20_authorize.srf?token=private-token#private-fragment'
    }
    login.navigateLoginPage = async () => true
    login.detectCurrentState = async () => (++checks === 25 ? 'EMAIL_INPUT' : 'UNKNOWN')
    login.handleState = async () => true
    login.finalizeLogin = async () => assert.fail('timed-out login must not verify or save a session')
    await assert.rejects(login.login(page, account, true), error => {
        assert.match(error.message, /Login timeout: exceeded maximum iterations/)
        assert.match(error.message, /25\/25/)
        assert.match(error.message, /EMAIL_INPUT/)
        assert.match(error.message, /login\.live\.com\/oauth20_authorize\.srf/)
        assert.doesNotMatch(error.message, /password|private-token|private-fragment|user:/)
        return true
    })
    assert.equal(checks, 25)
    assert.equal(listening, false)
})

test('Bing session validation uses the regional sign-in destination and verifies both platforms upstream', async () => {
    for (const isMobile of [false, true]) {
        const b = bot()
        b.isMobile = isMobile
        b.utils.wait = async () => {}
        b.browser = { utils: { tryDismissAllMessages: async () => {} } }
        const page = {
            goto: async url => {
                const u = new URL(url)
                assert.equal(u.hostname, 'cn.bing.com')
                assert.equal(u.searchParams.get('return_url'), 'https://cn.bing.com/')
            },
            url: () => 'https://cn.bing.com/',
            isClosed: () => false,
            request: {
                get: async url => {
                    assert.equal(new URL(url).hostname, 'cn.bing.com')
                    return { ok: () => true, json: async () => payload(2003) }
                }
            }
        }
        assert.equal(await new Login(b).verifyBingSession(page, account), true)
    }
    assert.equal(new URL(URLs.auth.bingSignInForCountry('US')).hostname, 'www.bing.com')
})

test('public Rewards about page requests authentication without claiming login success', async () => {
    const b = bot()
    const messages = []
    b.logger = { ...logger, info: (_mobile, _title, message) => messages.push(message) }
    const page = {
        waitForLoadState: async () => {},
        waitForSelector: async () => {
            throw new Error('No login selectors')
        },
        url: () => 'https://rewards.bing.com/about',
        request: { get: async () => ({ ok: () => false }) }
    }
    const login = new Login(b)
    assert.equal(await login.detectCurrentState(page), 'SIGN_IN_REQUIRED')
    assert.ok(messages.some(message => message.includes('未完成登录')))
})

test('Bing hostname alone cannot validate login, but verified zero-balance rewards data can', async () => {
    const b = bot()
    let data = payload(0)
    const page = {
        waitForLoadState: async () => {},
        waitForSelector: async () => {
            throw new Error('No login selectors')
        },
        url: () => 'https://cn.bing.com/',
        request: { get: async () => ({ ok: () => true, json: async () => data }) }
    }
    const login = new Login(b)
    assert.equal(await login.detectCurrentState(page), 'LOGGED_IN')
    data = payload(0)
    data.userInfo.isRewardsUser = false
    assert.equal(await login.detectCurrentState(page), 'SIGN_IN_REQUIRED')
})

test('verified existing Bing session is reusable even when Rewards redirects to about', async () => {
    const b = bot()
    const page = {
        waitForLoadState: async () => {},
        waitForSelector: async () => {
            throw new Error('No account lock')
        },
        url: () => 'https://rewards.bing.com/about',
        request: { get: async () => ({ ok: () => true, json: async () => payload(2003) }) }
    }
    assert.equal(await new Login(b).detectCurrentState(page), 'LOGGED_IN')
})

test('normal login reports failed authentication hosts once, removes listeners and does not save a failed session', async () => {
    const b = bot()
    b.config = { sessionPath: 'sessions' }
    b.utils.wait = async () => {}
    b.browser = { utils: { reloadBadPage: async () => {}, disableFido: async () => {} } }
    const messages = []
    b.logger = { ...logger, warn: (_mobile, _title, message) => messages.push(message) }
    let handler
    const failedRequest = {
        url: () => 'https://logincdn.msauth.net/script?token=secret',
        failure: () => ({ errorText: 'net::ERR_TUNNEL_CONNECTION_FAILED' })
    }
    const page = {
        on: (_event, callback) => {
            handler = callback
        },
        off: (_event, callback) => {
            assert.equal(callback, handler)
            handler = null
        },
        context: () => ({}),
        goto: async () => {
            handler(failedRequest)
            handler(failedRequest)
            throw new Error('page.goto: net::ERR_TUNNEL_CONNECTION_FAILED')
        },
        waitForLoadState: async () => {},
        isClosed: () => false,
        url: () => 'chrome-error://chromewebdata/'
    }
    await assert.rejects(new Login(b).login(page, account, true), /登录网络连接失败/)
    assert.equal(handler, null)
    assert.equal(messages.filter(message => message.includes('host=logincdn.msauth.net')).length, 1)
    assert.ok(messages.every(message => !message.includes('token=secret')))
})

test('failed navigation logs the target and network code and bounded recovery exits without success', async () => {
    const b = bot()
    const messages = []
    b.logger = { ...logger, warn: (_mobile, _title, message) => messages.push(message) }
    const login = new Login(b)
    const page = {
        goto: async () => {
            throw new Error(
                'page.goto: net::ERR_TUNNEL_CONNECTION_FAILED at https://login.microsoftonline.com/?secret=sensitive'
            )
        },
        url: () => 'chrome-error://chromewebdata/',
        waitForLoadState: async () => {}
    }
    assert.equal(await login.detectCurrentState(page), 'CHROMEWEBDATA_ERROR')
    assert.equal(await login.navigateLoginPage(page, URLs.rewards.userLogin), false)
    assert.ok(messages.some(message => message.includes('ERR_TUNNEL_CONNECTION_FAILED')))
    assert.ok(messages.every(message => !message.includes('secret') && !message.includes('恢复导航成功')))
    assert.equal(await login.handleState('CHROMEWEBDATA_ERROR', page, account), true)
    await assert.rejects(
        login.handleState('CHROMEWEBDATA_ERROR', page, account),
        /Microsoft 登录网络连接失败.*ERR_TUNNEL_CONNECTION_FAILED/
    )
})

test('about redirect re-enters regional authentication and validates the refreshed landing URL in the same iteration', async () => {
    const b = bot()
    b.utils.wait = async () => {}
    b.browser = { utils: { tryDismissAllMessages: async () => {} } }
    let location = 'https://rewards.bing.com/about'
    let navigations = 0
    const page = {
        goto: async () => {
            navigations++
            location = navigations === 1 ? 'https://rewards.bing.com/about' : 'https://cn.bing.com/'
        },
        url: () => location,
        isClosed: () => false,
        waitForLoadState: async () => {},
        waitForSelector: async () => {
            throw new Error('No account lock')
        },
        request: { get: async () => ({ ok: () => navigations >= 2, json: async () => payload(2003) }) }
    }
    assert.equal(await new Login(b).verifyBingSession(page, account), true)
    assert.equal(navigations, 2)
})

test('navigation that resolves on a browser network error or HTTP 403 is still a failure', async () => {
    const b = bot()
    const login = new Login(b)
    assert.equal(
        await login.navigateLoginPage(
            {
                goto: async () => undefined,
                url: () => 'chrome-error://chromewebdata/'
            },
            URLs.auth.loginLive
        ),
        false
    )
    assert.equal(
        await login.navigateLoginPage(
            {
                goto: async () => ({ status: () => 403 }),
                url: () => 'https://login.live.com/'
            },
            URLs.auth.loginLive
        ),
        false
    )
})

test('anonymous Bing pages never validate mobile sessions or overwrite saved sessions', async () => {
    for (const isMobile of [false, true]) {
        const b = bot()
        b.isMobile = isMobile
        b.config = { sessionPath: 'sessions' }
        b.utils.wait = async () => {}
        b.browser = { utils: { tryDismissAllMessages: async () => {} } }
        const anonymous = payload(0)
        anonymous.userInfo.isRewardsUser = false
        const page = {
            goto: async () => {},
            url: () => 'https://cn.bing.com/',
            isClosed: () => false,
            request: { get: async () => ({ ok: () => true, json: async () => anonymous }) },
            context: () => assert.fail('unverified login must not save or alter media configuration')
        }
        await assert.rejects(new Login(b).finalizeLogin(page, account, true), /未通过上游验证/)
    }
})

test('login CLI releases the process on success and failure even when dependencies retain handles', async () => {
    for (const fails of [false, true]) {
        const exits = []
        const deps = {
            ...indexDeps,
            './util/Validator': { checkNodeVersion() {} },
            './util/SessionStore': { closeSessionStore() {} }
        }
        for (const module of ['Discord', 'Ntfy', 'Telegram', 'PushPlus', 'ServerChan', 'ClawBot']) {
            deps[`./logging/${module}`] = { [`flush${module}Queue`]: async () => {} }
        }
        const b = {
            logger,
            initialize: async () => {},
            run: async () => {
                if (fails) throw new Error('upstream rejected session')
            }
        }
        const { main } = load(
            'src/index.ts',
            deps,
            source =>
                source
                    .slice(0, source.lastIndexOf('\nmain().catch'))
                    .replace('const rewardsBot = new MicrosoftRewardsBot()', 'const rewardsBot = mainBot') +
                '\nexports.main = main;',
            { mainBot: b, process: { env: { REWARDS_LOGIN_ONLY: 'desktop' }, on() {}, exit: code => exits.push(code) } }
        )
        await main()
        assert.deepEqual(exits, [fails ? 1 : 0])
    }
})

test('account lifecycle clears previous balances and actions before browser startup', async () => {
    const b = runner()
    Object.assign(b.userData, { initialPoints: 12764, currentPoints: 12764, gainedPoints: 50 })
    b.nextActions = { old: 'old' }
    b.nextRouterStateTree = 'old'
    let resets = 0
    b.browser.func.resetAccountState = () => resets++
    b.browserFactory.createBrowser = async () => {
        throw new Error('browser stopped')
    }
    await assert.rejects(b.runAccount(account), /browser stopped/)
    assert.equal(b.userData.initialPoints, 0)
    assert.equal(b.userData.currentPoints, 0)
    assert.equal(b.userData.gainedPoints, 0)
    assert.equal(Object.keys(b.nextActions).length, 0)
    assert.equal(b.nextRouterStateTree, '')
    assert.equal(resets, 1)
})

test('unverified initial and final balances never produce successful revenue', async () => {
    for (const invalidAt of [0, 1]) {
        const b = runner()
        let call = 0
        b.browser.func.getAllAccountPoints = async () => ({
            balanceVerified: call++ !== invalidAt,
            availablePoints: invalidAt === 0 ? 0 : 18722
        })
        await assert.rejects(b.runAccount(account), /余额无法核实/)
    }
    const b = runner()
    const balances = [0, 3]
    b.browser.func.getAllAccountPoints = async () => ({ balanceVerified: true, availablePoints: balances.shift() })
    const result = await b.runAccount(account)
    assert.equal(result.initialPoints, 0, 'a verified zero balance remains valid')
    assert.equal(result.collectedPoints, 3)
})

test('unavailable dashboard stops the account before tasks and earnings reporting', async () => {
    const b = runner()
    b.browser.func.getDashboardData = async () => new BrowserFunc(bot()).createFallbackDashboardData()
    b.browser.func.getAllAccountPoints = async () => assert.fail('must not request earnings from unknown dashboard')
    await assert.rejects(b.runAccount(account), /仪表板数据不可用/)
})

test('fallback state and diagnostic flags reset between accounts', () => {
    const f = new BrowserFunc(bot())
    f.useFlyoutDashboardFallback = true
    f.rewardsDeploymentId = 'old'
    f.botMetricsLoggedPlatforms.add('DESKTOP')
    f.resetAccountState()
    assert.equal(f.useFlyoutDashboardFallback, false)
    assert.equal(f.rewardsDeploymentId, '')
    assert.equal(f.botMetricsLoggedPlatforms.size, 0)
})
