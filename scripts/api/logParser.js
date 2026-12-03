const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g')

export function stripAnsi(str) {
    return typeof str === 'string' ? str.replace(ANSI_RE, '') : str
}

const LINE_RE = /^\[([^\]]*)\] \[([^\]]*)\] \[(INFO|WARN|ERROR|DEBUG)\] (MAIN|MOBILE|DESKTOP) \[([^\]]*)\] ([\s\S]*)$/

const SEVERITY = { debug: 0, info: 1, warn: 2, error: 3 }

export function severityRank(level) {
    return SEVERITY[level] ?? 1
}

export function parseLogLine(rawInput, source = 'stdout') {
    const raw = stripAnsi(String(rawInput))
    const match = raw.match(LINE_RE)

    if (match) {
        const [, ts, user, levelTag, platform, title, message] = match
        return {
            ts,
            level: levelTag.toLowerCase(),
            user: user || null,
            platform,
            title,
            message,
            source,
            parsed: true,
            raw
        }
    }

    let level = source === 'stderr' ? 'error' : 'info'
    if (/\b(ERROR|Error:|ERR!|FATAL|Traceback|Unhandled)\b/.test(raw)) level = 'error'
    else if (/\b(WARN|WARNING|Deprecat)/i.test(raw)) level = 'warn'

    return {
        ts: null,
        level,
        user: null,
        platform: null,
        title: null,
        message: raw,
        source,
        parsed: false,
        raw
    }
}

export function createRunState(accounts = []) {
    const state = {
        mode: 'tasks',
        version: null,
        clusters: null,
        accountsTotal: accounts.length || null,
        currentEmail: null,
        userToEmail: {}, // log "user" (email localpart) -> full email, for attributing live lines
        lastPointUpdateAt: null,
        pointEventTotals: {}, // account/platform activity totals, for cumulative completion logs
        totals: null, // { collected, oldTotal, newTotal, runtimeMinutes, accountsProcessed }
        order: [], // configured execution order, including accounts not started yet
        accounts: {}, // email -> account summary
        errors: [], // recent error/warn messages { ts, level, title, message }
        finished: false,
        pendingDelay: null // { seconds, nextEmail, sinceTs } while waiting between accounts/workers
    }
    for (const { email } of accounts) ensureAccount(state, email).started = false
    return state
}

function ensureAccount(state, email) {
    if (!email) return null
    if (!state.accounts[email]) {
        state.accounts[email] = {
            email,
            started: true,
            geoLocale: null,
            locale: null,
            cachedRegion: null,
            initialPoints: null,
            collectedPoints: null,
            finalPoints: null,
            earnable: null, // { mobile, browser, app }; browser is the desktop search pool
            searchSummary: null, // { mobile, desktop, bonus, total }
            streakProtection: null, // { enabled, remainingDays, streakCounter, updatedAt }
            edgeBrowsing: null, // background Edge activity progress and ETA
            durationSeconds: null,
            success: null,
            error: null,
            live: {
                balance: null, // latest known available-points balance
                gained: 0, // points earned so far this run (per this account)
                bySource: {}, // keyed by normalized activity source
                lastUpdateTs: null
            }
        }
        state.order.push(email)
    }
    return state.accounts[email]
}

// Patterns adapted for both Chinese and English logs in Microsoft-Rewards-Script.
// Supports both upstream English logs and Chinese-localized logs seamlessly.
const RE = {
    runStart:
        /^(?:启动微软奖励脚本|Starting Microsoft Rewards Script) \| v(\S+) \| (?:账户数|Accounts): (\d+) \| (?:集群数|Clusters): (\d+)/i,
    accountStart:
        /^(?:开始处理账户|Starting account): (\S+) \| geoLocale: ([^|]+?)(?: \| locale: (\S+))?(?: \| (?:缓存区域|cachedRegion): (\S+))?\s*$/i,
    earnable:
        /^(?:今日可赚取|Earnable today) \| (?:移动端|Mobile): (\d+) \| (?:浏览器|Browser): (\d+) \| App: (\d+) \| (\S+) \| locale: (\S+)\s*$/i,
    searchSummary:
        /^(?:搜索汇总|Search summary) \| (?:移动端|mobile)=(-?\d+) \| (?:桌面端|desktop)=(-?\d+) \| (?:额外|bonus)=(-?\d+) \| (?:总计|total)=(-?\d+)/i,
    streakProtection:
        /^(?:快照完成|Snapshot completed) \| offers=(\d+) \| (?:可上报|reportable)=(\d+) \| streaks=(\d+) \| (?:连续保护已启用|streakProtectionEnabled)=(true|false|null) \| (?:连续保护剩余天数|streakProtectionRemainingDays)=(\d+|null) \| (?:连续计数|streakCounter)=(\d+|null) \| (?:等级|level)=([^|]+) \| (?:账户|account)=(\S+@\S+)$/i,
    accountEnd:
        /^(?:账户完成|Account completed): (\S+) \| (?:获得积分|pointsGained)=(-?\d+) \| (?:原余额|originalBalance|initialPoints)=(\d+) \| (?:现余额|currentBalance|finalPoints)=(\d+) \| (?:持续秒数|durationSeconds)=([\d.]+)/i,
    runEnd: /^(?:全部账户完成|All accounts completed) \| (?:处理账户数|accountsProcessed)=(\d+) \| (?:获得积分|pointsGained)=(-?\d+) \| (?:原余额|originalBalance|initialPoints)=(\d+) \| (?:现余额|currentBalance|finalPoints)=(\d+) \| (?:运行分钟数|runtimeMinutes)=([\d.]+)/i,
    accountError: /^(\S+@\S+) \| (?:错误|error)=([\s\S]+)$/i,
    flowFailed: /(?:(\S+@\S+) 的.*流程失败:|^(\S+@\S+) flow failed:)/i,
    accountDelay: /^(?:等待|Waiting) ([\d.]+) (?:秒后开始下一个账户|seconds before next account)(?: \((\S+@\S+)\))?/i,

    searchStart: /^(?:开始必应搜索|Starting Bing search) \| (?:当前余额|currentBalance)=(\d+)/i,
    flowCollected:
        /^(?:积分已收集(?:完毕)?|Points collected) \| (?:获得积分|本次净获得|pointsGained)=[+]?(-?\d+) \| (?:现余额|currentBalance)=(\d+) \| (?:账户|account)=(\S+@\S+)/i
}

function numericField(message, name) {
    const match = message.match(new RegExp(`(?:^| \\| )${name}=(-?\\d+(?:\\.\\d+)?)(?= \\| |$)`))
    return match ? Number(match[1]) : null
}

function fractionField(message, name) {
    const match = message.match(new RegExp(`(?:^| \\| )${name}=(\\d+)\\/(\\d+)(?= \\| |$)`))
    return match ? { current: Number(match[1]), total: Number(match[2]) } : null
}

function eventTime(entry) {
    return entry.receivedAt ?? entry.ts ?? null
}

function accountEmailForEntry(state, entry) {
    return (entry.user && state.userToEmail[entry.user]) || state.currentEmail || null
}

function pointEventSource(title, message) {
    switch (title) {
        case 'SEARCH-BING':
            return message.startsWith('必应搜索完成') ||
                message.includes('pointsGained=') ||
                message.startsWith('获得积分=')
                ? 'search'
                : null
        case 'SEARCH-BONUS':
            return message.startsWith('必应搜索完成') ||
                message.includes('pointsGained=') ||
                message.startsWith('获得积分=')
                ? 'bonus'
                : null
        case 'READ-TO-EARN':
            return message.startsWith('文章后的积分变化') ||
                message.startsWith('未获得积分，停止读文赚积分') ||
                message.startsWith('已阅读第') ||
                message.startsWith('读文赚积分完成') ||
                message.startsWith('Read article') ||
                message.startsWith('Read to earn complete') ||
                message.includes('pointsGained=')
                ? 'read'
                : null
        case 'DAILY-CHECK-IN':
            return message.startsWith('每日签到完成') ||
                message.startsWith('Completed Daily Check-In') ||
                message.includes('pointsGained=')
                ? 'checkIn'
                : null
        case 'CLAIM-BONUS-POINTS':
            return message.startsWith('领取奖励积分完成') ||
                message.startsWith('没有可领取的积分') ||
                message.startsWith('Completed ClaimBonusPoints') ||
                message.includes('pointsGained=')
                ? 'claimBonus'
                : null
        case 'CLAIM-REWARD':
            return message.startsWith('奖励已领取') ||
                message.startsWith('Reward claimed') ||
                message.includes('pointsGained=')
                ? 'claimReward'
                : null
        case 'URL-REWARD':
            return message.startsWith('UrlReward 完成') ||
                message.startsWith('UrlReward 未获得积分') ||
                message.startsWith('Completed UrlReward') ||
                message.includes('pointsGained=')
                ? 'urlReward'
                : null
        case 'VISUAL-SEARCH':
            return message.startsWith('每日视觉搜索完成') ||
                message.startsWith('每日视觉搜索已记录') ||
                message.startsWith('Daily visual search done') ||
                message.includes('pointsGained=')
                ? 'visualSearch'
                : null
        case 'APP-REWARD':
            return message.startsWith('AppReward 完成') ||
                message.startsWith('AppReward 完成但未获得积分') ||
                message.startsWith('Completed AppReward') ||
                message.includes('pointsGained=')
                ? 'appReward'
                : null
        case 'PUNCHCARD':
            return message.includes('COMPLETE') ||
                message.includes('in progress') ||
                message.includes('Reported child') ||
                message.includes('pointsGained=')
                ? 'punchcard'
                : null
        case 'SEARCH-ON-BING-SEARCH':
            return message.startsWith('SearchOnBing 活动完成') ||
                message.startsWith('SearchOnBing activity completed') ||
                message.includes('pointsGained=')
                ? 'searchOnBing'
                : null
        default:
            return null
    }
}

function applyLivePoints(state, entry) {
    const msg = entry.message ?? ''

    const target = email => ensureAccount(state, email || accountEmailForEntry(state, entry))
    const num = s => {
        const n = Number(s)
        return Number.isFinite(n) ? n : null
    }
    const touch = acc => {
        const at = eventTime(entry)
        acc.live.lastUpdateTs = at
        state.lastPointUpdateAt = at
    }
    const setBalance = (acc, balance) => {
        if (!acc || balance == null) return false
        if (acc.live.balance === balance) return false
        acc.live.balance = balance
        touch(acc)
        return true
    }
    const addGain = (acc, gained, balance, source, cumulative = false) => {
        if (!acc) return false
        const key = `${acc.email}|${entry.platform}|${source}`
        const previous = state.pointEventTotals[key] || 0
        if (cumulative) gained = Math.max(0, gained - previous)
        let changed = false
        if (balance != null && acc.live.balance !== balance) {
            acc.live.balance = balance
            changed = true
        }
        if (gained > 0) {
            state.pointEventTotals[key] = previous + gained
            acc.live.gained += gained
            acc.live.bySource[source] = (acc.live.bySource[source] || 0) + gained
            changed = true
        }
        if (changed) touch(acc)
        return changed
    }

    let m
    if (entry.title === 'POINTS-ALL') {
        const text = msg.replaceAll('\\n', '\n')
        const email = text.match(/账号:\s*(\S+@\S+)/)?.[1]
        const points = text.match(/可用积分余额:\s*([\d,，]+)/)?.[1]
        if (email && points) {
            const acc = target(email)
            const balance = Number(points.replaceAll(',', '').replaceAll('，', ''))
            acc.initialPoints ??= balance
            return setBalance(acc, balance)
        }
    }
    if ((entry.title === 'SEARCH-BING' || entry.title === 'SEARCH-BONUS') && (m = msg.match(RE.searchStart))) {
        return setBalance(target(), num(m[1]))
    }

    if (entry.title === 'FLOW' && (m = msg.match(RE.flowCollected))) {
        const acc = target(m[3])
        if (!acc) return false
        const total = Number(m[1])
        const balance = Number(m[2])
        const changed = acc.live.gained !== total || acc.live.balance !== balance
        acc.live.gained = total
        acc.live.balance = balance
        if (changed) touch(acc)
        return changed
    }

    const source = pointEventSource(entry.title, msg)
    if (!source) return false

    // DEBUG responses repeat the INFO completion event; they are diagnostic only.
    if (entry.level === 'debug') return false
    const gained = numericField(msg, 'pointsGained') ?? numericField(msg, '获得积分')
    const balance = numericField(msg, 'currentBalance') ?? numericField(msg, '当前余额')
    if (gained == null && balance == null) return false
    const cumulative = /^(?:读文赚积分完成|Read to earn complete|必应搜索完成|奖励搜索(?:完成|中止))/.test(msg)
    return addGain(target(), gained ?? 0, balance, source, cumulative)
}

function applyEdgeBrowsing(state, entry) {
    if (entry.title !== 'EDGE-BROWSING') return null

    const account = ensureAccount(state, accountEmailForEntry(state, entry))
    if (!account) return null

    const message = entry.message ?? ''
    const finalReports =
        message.startsWith('后台 Edge 浏览活动结束') || message.startsWith('Finished background Edge browsing activity')
            ? numericField(message, 'reports')
            : null
    const progress =
        fractionField(message, 'reportsCompleted') ??
        fractionField(message, 'report') ??
        (finalReports != null ? { current: finalReports, total: finalReports } : null)
    const previous = account.edgeBrowsing ?? {
        status: 'pending',
        targetMinutes: null,
        serverIntervalMinutes: null,
        reportsCompleted: 0,
        reportsTotal: null,
        reportsRemaining: null,
        scheduledMinutesCovered: 0,
        nextReportInSeconds: null,
        estimatedRemainingMinutes: null,
        elapsedMinutes: null,
        accepted: 0,
        duplicates: 0,
        failed: 0,
        waitingForBackground: false,
        updatedAt: null
    }

    if (
        message.startsWith('开始后台 Edge 浏览活动') ||
        message.startsWith('Started background Edge browsing activity')
    ) {
        previous.status = 'running'
        previous.targetMinutes = numericField(message, 'targetMinutes')
        previous.serverIntervalMinutes = numericField(message, 'serverIntervalMinutes')
        previous.reportsTotal = numericField(message, 'reports')
        previous.reportsRemaining = previous.reportsTotal
        previous.scheduledMinutesCovered = 0
        previous.estimatedRemainingMinutes = numericField(message, 'estimatedDurationMinutes')
        previous.waitingForBackground = false
    } else if (message.startsWith('Edge 浏览进度') || message.startsWith('Edge browsing progress')) {
        previous.status = 'running'
    } else if (message.startsWith('已提交 Edge 浏览报告') || message.startsWith('Submitted Edge browsing report')) {
        previous.status = 'running'
        previous.nextReportInSeconds = null
    } else if (
        message.startsWith('后台 Edge 浏览活动结束') ||
        message.startsWith('Finished background Edge browsing activity')
    ) {
        const duplicates = numericField(message, 'duplicates') ?? previous.duplicates
        const failed = numericField(message, 'failed') ?? previous.failed
        const serverCompleteMatch = message.match(/(?:^| \| )serverComplete=(true|false)(?= \| |$)/)
        const serverComplete = serverCompleteMatch ? serverCompleteMatch[1] === 'true' : null

        if (serverComplete === true) previous.status = 'complete'
        else if (serverComplete === false) previous.status = 'partial'
        else previous.status = duplicates > 0 || failed > 0 ? 'partial' : 'complete'

        previous.reportsRemaining = serverComplete === false ? previous.reportsRemaining : 0
        previous.nextReportInSeconds = null
        previous.estimatedRemainingMinutes = 0
        previous.waitingForBackground = false
    } else if (message === 'Edge 浏览连击（Browsing Streak）已完成' || message === 'Edge browsing streak completed') {
        previous.status = 'complete'
        previous.reportsRemaining = 0
        previous.nextReportInSeconds = null
        previous.estimatedRemainingMinutes = 0
        previous.waitingForBackground = false
    } else if (
        message === '该账户无法使用 Edge 浏览连击（Browsing Streak）' ||
        message === 'Account is not eligible for Edge browsing streak' ||
        message.startsWith('跳过：') ||
        message.startsWith('Skipping:')
    ) {
        previous.status = 'skipped'
        previous.waitingForBackground = false
    } else if (
        message.startsWith('后台 Edge 浏览活动失败') ||
        message.startsWith('意外的后台任务失败') ||
        message.startsWith('Background Edge browsing activity failed') ||
        message.startsWith('Unexpected background task failure')
    ) {
        previous.status = 'failed'
        previous.waitingForBackground = false
    } else if (message === '后台活动已取消' || message === 'Background activity cancelled') {
        previous.status = 'cancelled'
        previous.waitingForBackground = false
    } else if (message.startsWith('前台活动已完成；') || message.startsWith('Foreground activities finished;')) {
        previous.waitingForBackground = true
    } else {
        return null
    }

    if (progress?.current != null) previous.reportsCompleted = progress.current
    if (progress?.total != null) previous.reportsTotal = progress.total

    const reportsRemaining = numericField(message, 'reportsRemaining')
    const scheduledMinutes = fractionField(message, 'scheduledMinutesCovered')
    const nextReportInSeconds = numericField(message, 'nextReportInSeconds')
    const estimatedRemainingMinutes = numericField(message, 'estimatedRemainingMinutes')
    const elapsedMinutes = numericField(message, 'elapsedMinutes')
    const accepted = numericField(message, 'accepted')
    const duplicates = numericField(message, 'duplicates')
    const failed = numericField(message, 'failed')

    if (reportsRemaining != null) previous.reportsRemaining = reportsRemaining
    if (scheduledMinutes?.current != null) previous.scheduledMinutesCovered = scheduledMinutes.current
    if (nextReportInSeconds != null) previous.nextReportInSeconds = nextReportInSeconds
    if (estimatedRemainingMinutes != null) previous.estimatedRemainingMinutes = estimatedRemainingMinutes
    if (elapsedMinutes != null) previous.elapsedMinutes = elapsedMinutes
    if (accepted != null) previous.accepted = accepted
    if (duplicates != null) previous.duplicates = duplicates
    if (failed != null) previous.failed = failed

    previous.updatedAt = eventTime(entry)
    account.edgeBrowsing = previous
    return 'edge-browsing'
}

export function applyLogToRunState(state, entry) {
    const msg = entry.message ?? ''

    if (entry.level === 'error' || entry.level === 'warn') {
        state.errors.push({
            ts: entry.ts,
            level: entry.level,
            title: entry.title,
            message: msg
        })
        if (state.errors.length > 200) state.errors.shift()

        const ff = msg.match(RE.flowFailed)
        if (ff) {
            const acc = ensureAccount(state, ff[1] || ff[2])
            if (acc) {
                acc.error = msg
                acc.started = true
                acc.success = acc.success === true ? true : false
            }
        }
    }

    if (!entry.parsed) return null

    if (applyLivePoints(state, entry)) return 'points'
    const edgeBrowsingEvent = applyEdgeBrowsing(state, entry)
    if (edgeBrowsingEvent) return edgeBrowsingEvent

    let m
    switch (entry.title) {
        case 'LOGIN-ONLY': {
            const email = msg.match(/(?:^| \| )账户=(\S+@\S+)/)?.[1]
            if (!email) break
            state.mode = 'login'
            state.accountsTotal = 1
            state.currentEmail = email
            ensureAccount(state, email).started = true
            if (entry.user) state.userToEmail[entry.user] = email
            return 'login-start'
        }
        case 'LOGIN-ONLY-END':
        case 'LOGIN-ONLY-ERROR': {
            const email = msg.match(/(?:^| \| )账户=(\S+@\S+)/)?.[1]
            const account = ensureAccount(state, email)
            if (!account) break
            state.mode = 'login'
            state.finished = true
            account.success = entry.title === 'LOGIN-ONLY-END'
            if (!account.success) account.error = msg
            return 'login-end'
        }
        case 'RUN-START':
            if ((m = msg.match(RE.runStart))) {
                state.version = m[1]
                state.accountsTotal = Number(m[2])
                state.clusters = Number(m[3])
                state.finished = false
                state.pendingDelay = null
                return 'run-start'
            }
            break

        case 'ACCOUNT-START':
            if ((m = msg.match(RE.accountStart))) {
                const acc = ensureAccount(state, m[1])
                if (acc) {
                    acc.started = true
                    acc.geoLocale = m[2].trim()
                    acc.locale = m[3] || null
                    acc.cachedRegion = m[4] || null
                }
                state.currentEmail = m[1]
                if (entry.user) state.userToEmail[entry.user] = m[1] // map localpart -> full email
                state.pendingDelay = null
                return 'account-start'
            }
            break

        case 'ACCOUNT-DELAY':
            if ((m = msg.match(RE.accountDelay))) {
                state.pendingDelay = {
                    seconds: Number(m[1]),
                    nextEmail: m[2] || null,
                    sinceTs: eventTime(entry)
                }
                return 'account-delay'
            }
            break

        case 'POINTS':
            if ((m = msg.match(RE.earnable))) {
                const email = m[4]
                const acc = ensureAccount(state, email)
                if (acc) {
                    acc.earnable = { mobile: Number(m[1]), browser: Number(m[2]), app: Number(m[3]) }
                    acc.locale ??= m[5]
                }
                state.currentEmail = email
            }
            break

        case 'SEARCH-MANAGER':
            if ((m = msg.match(RE.searchSummary))) {
                const acc = ensureAccount(state, accountEmailForEntry(state, entry))
                if (acc) {
                    acc.searchSummary = {
                        mobile: Number(m[1]),
                        desktop: Number(m[2]),
                        bonus: Number(m[3]),
                        total: Number(m[4])
                    }
                }
            }
            break

        case 'REACT-PARSE':
            if ((m = msg.match(RE.streakProtection))) {
                const acc = ensureAccount(state, m[8])
                if (acc) {
                    acc.streakProtection = {
                        enabled: m[4] === 'null' ? null : m[4] === 'true',
                        remainingDays: m[5] === 'null' ? null : Number(m[5]),
                        streakCounter: m[6] === 'null' ? null : Number(m[6]),
                        updatedAt: eventTime(entry)
                    }
                }
                return 'streak-protection'
            }
            break

        case 'ACCOUNT-END':
            if ((m = msg.match(RE.accountEnd))) {
                const acc = ensureAccount(state, m[1])
                if (acc) {
                    acc.collectedPoints = Number(m[2])
                    acc.started = true
                    acc.initialPoints = Number(m[3])
                    acc.finalPoints = Number(m[4])
                    acc.durationSeconds = Number(m[5])
                    acc.success = true
                    acc.error = null
                    acc.live.gained = Number(m[2])
                    acc.live.balance = Number(m[4])
                    const at = eventTime(entry)
                    acc.live.lastUpdateTs = at
                    state.lastPointUpdateAt = at
                }
                return 'account-end'
            }
            break

        case 'ACCOUNT-SKIP': {
            const match = msg.match(/^(?:跳过账户|Skipping account): (\S+@\S+) \| (?:原因|reason)=(.+?)(?: \| |$)/i)
            if (match) {
                const acc = ensureAccount(state, match[1])
                acc.error = match[2]
                acc.started = true
                acc.success = false
                return 'account-error'
            }
            break
        }

        case 'ACCOUNT-ERROR':
            if ((m = msg.match(RE.accountError))) {
                const acc = ensureAccount(state, m[1])
                if (acc) {
                    acc.error = m[2].trim()
                    acc.started = true
                    acc.success = false
                }
                return 'account-error'
            }
            break

        case 'RUN-END':
            if ((m = msg.match(RE.runEnd))) {
                state.totals = {
                    accountsProcessed: Number(m[1]),
                    collected: Number(m[2]),
                    oldTotal: Number(m[3]),
                    newTotal: Number(m[4]),
                    runtimeMinutes: Number(m[5])
                }
                state.finished = true
                state.pendingDelay = null
                return 'run-end'
            }
            break

        default:
            break
    }

    return null
}

function accountCollected(a) {
    if (typeof a.collectedPoints === 'number') return a.collectedPoints
    return a.live?.gained ?? 0
}

export function summarizeRunState(state) {
    const accounts = state.order.map(email => state.accounts[email])
    const collected = state.totals?.collected ?? accounts.reduce((sum, a) => sum + accountCollected(a), 0)

    const current = state.currentEmail ? state.accounts[state.currentEmail] : null
    return {
        mode: state.mode,
        version: state.version,
        clusters: state.clusters,
        accountsTotal: state.accountsTotal,
        accountsSeen: accounts.filter(account => account.started).length,
        accountsCompleted: accounts.filter(account => account.success != null).length,
        collected,
        totals: state.totals,
        finished: state.finished,
        pendingDelay: state.pendingDelay,
        live: {
            currentAccount: state.currentEmail,
            currentBalance: current?.live?.balance ?? null,
            gained: collected,
            updatedAt: state.lastPointUpdateAt
        },
        accounts
    }
}
