import { buildExcludedAccountsEnv, loadAccounts } from './accounts.js'
import { readSchedule } from './scheduleStore.js'

function parsePositiveStep(raw) {
    const step = Number(raw)
    return Number.isInteger(step) && step >= 1 ? step : null
}

export function matchesCronField(expr, value, { min, max, wrapSeven = false } = {}) {
    if (typeof expr !== 'string' || !expr.trim()) return false
    const target = wrapSeven && value === 0 ? 0 : value

    for (const rawPart of expr.trim().split(',')) {
        const part = rawPart.trim()
        if (!part) continue

        const pieces = part.split('/')
        if (pieces.length > 2) continue

        const step = pieces.length === 2 ? parsePositiveStep(pieces[1]) : 1
        if (step === null) continue

        const range = pieces[0]
        let lo
        let hi
        if (range === '*') {
            lo = min
            hi = max
        } else if (range.includes('-')) {
            const bounds = range.split('-')
            if (bounds.length !== 2) continue
            lo = Number(bounds[0])
            hi = Number(bounds[1])
        } else {
            lo = Number(range)
            hi = Number(range)
        }

        if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < min || hi > max || lo > hi) {
            continue
        }

        for (let v = lo; v <= hi; v += step) {
            const normalized = wrapSeven && v === 7 ? 0 : v
            if (normalized === target) return true
        }
    }
    return false
}

function getLocalParts(date, timeZone) {
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone,
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            hour: 'numeric',
            minute: 'numeric',
            weekday: 'short',
            hour12: false
        }).formatToParts(date)

        const map = Object.fromEntries(parts.map(p => [p.type, p.value]))
        const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
        const hourRaw = Number(map.hour)
        const hour = hourRaw === 24 ? 0 : hourRaw
        const minute = Number(map.minute)
        const day = Number(map.day)
        const month = Number(map.month)
        const year = Number(map.year)
        const dow = weekdayMap[map.weekday]
        if (
            Number.isInteger(year) &&
            Number.isInteger(month) &&
            Number.isInteger(day) &&
            Number.isInteger(hour) &&
            Number.isInteger(minute) &&
            Number.isInteger(dow)
        ) {
            return { year, month, day, hour, minute, dow }
        }
    } catch {
        // Fallback to local Date getters when TZ is invalid or unsupported.
    }

    return {
        year: date.getFullYear(),
        month: date.getMonth() + 1,
        day: date.getDate(),
        hour: date.getHours(),
        minute: date.getMinutes(),
        dow: date.getDay()
    }
}

export function matchesCronDate(cronExpr, date = new Date(), timeZone = undefined) {
    if (typeof cronExpr !== 'string') return false
    const fields = cronExpr.trim().split(/\s+/)
    if (fields.length !== 5) return false

    const [minExpr, hourExpr, domExpr, monthExpr, dowExpr] = fields
    const parts = getLocalParts(date, timeZone)

    if (!matchesCronField(minExpr, parts.minute, { min: 0, max: 59 })) return false
    if (!matchesCronField(hourExpr, parts.hour, { min: 0, max: 23 })) return false
    if (!matchesCronField(monthExpr, parts.month, { min: 1, max: 12 })) return false

    const domWild = domExpr === '*'
    const dowWild = dowExpr === '*'
    const domMatch = matchesCronField(domExpr, parts.day, { min: 1, max: 31 })
    const dowMatch = matchesCronField(dowExpr, parts.dow, { min: 0, max: 7, wrapSeven: true })

    if (domWild && dowWild) return true
    if (domWild) return dowMatch
    if (dowWild) return domMatch
    // Standard Vixie cron: if both DOM and DOW are restricted, either match triggers.
    return domMatch || dowMatch
}

export function formatMinuteKey(date = new Date(), timeZone = undefined) {
    const p = getLocalParts(date, timeZone)
    const pad = n => String(n).padStart(2, '0')
    return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}`
}

export class WindowsScheduler {
    constructor({ dataRoot, pm, log = () => {}, pollMs = 15_000, now = () => new Date() }) {
        this.dataRoot = dataRoot
        this.pm = pm
        this.log = log
        this.pollMs = pollMs
        this.now = now
        this.schedule = null
        this.timer = null
        this.lastFiredKey = null
    }

    start() {
        this.reload()
        if (this.timer) return
        this.timer = setInterval(() => {
            this.tick()
        }, this.pollMs)
        if (typeof this.timer.unref === 'function') this.timer.unref()
    }

    stop() {
        if (this.timer) {
            clearInterval(this.timer)
            this.timer = null
        }
    }

    reload() {
        try {
            this.apply(readSchedule(this.dataRoot))
        } catch (err) {
            this.log('WARN', `Failed to load schedule for Windows scheduler: ${err?.message ?? err}`)
        }
    }

    apply(schedule) {
        const prevCron = this.schedule?.cron
        this.schedule = schedule ? { ...schedule } : null
        if (prevCron !== this.schedule?.cron) {
            this.lastFiredKey = null
        }
        if (this.schedule?.enabled && this.schedule?.cron) {
            this.log('INFO', `Windows scheduler armed: "${this.schedule.cron}" (TZ=${this.schedule.timezone})`)
        } else {
            this.log('INFO', 'Windows scheduler disabled.')
        }
    }

    tick() {
        const s = this.schedule
        if (!s || !s.enabled || !s.cron) return false

        const current = this.now()
        const tz = process.env.TZ || undefined
        if (!matchesCronDate(s.cron, current, tz)) return false

        const minuteKey = formatMinuteKey(current, tz)
        if (this.lastFiredKey === minuteKey) return false
        this.lastFiredKey = minuteKey

        if (this.pm.getStatus().state !== 'idle') {
            if (s.skipIfRunning !== false) {
                this.pm.note('info', `[定时调度] 跳过 ${s.cron}：当前已有任务正在运行。`)
                return false
            }
        }

        try {
            const overrides = {}
            if (s.excludedAccountIndexes?.length) {
                const selection = buildExcludedAccountsEnv(s.excludedAccountIndexes)
                overrides.env = selection.env
                overrides.accounts = selection.includedAccounts
            } else {
                overrides.accounts = loadAccounts().map(({ index, email }) => ({ index, email }))
            }
            const info = this.pm.start(overrides)
            this.pm.note('info', `[定时调度] 已按计划 (${s.cron}) 自动启动运行 (pid ${info.pid})。`)
            return true
        } catch (err) {
            this.pm.note('error', `[定时调度] 启动失败：${err instanceof Error ? err.message : String(err)}`)
            return false
        }
    }
}
