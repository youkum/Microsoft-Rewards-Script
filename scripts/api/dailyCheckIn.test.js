import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
require('ts-node/register/transpile-only')
const { DailyCheckIn } = require('../../src/functions/activities/app/DailyCheckIn.ts')

function fixture(payload, options = {}) {
    const messages = []
    const bot = {
        accessToken: 'synthetic-token',
        isMobile: true,
        userData: { currentPoints: 100, gainedPoints: 0, geoLocale: 'CN', langCode: 'zh-CN' },
        logger: Object.fromEntries(
            ['info', 'debug', 'warn', 'error'].map(level => [
                level,
                (_platform, title, message) => messages.push({ level, title, message })
            ])
        ),
        browser: { func: { getCurrentPoints: async () => options.liveBalance ?? null } },
        http: {
            async request(request) {
                assert.equal(request.method, 'POST')
                assert.equal(JSON.parse(request.data).type, 103)
                if (options.error) throw options.error
                return { status: options.status ?? 200, data: payload }
            }
        }
    }
    return { bot, messages, activity: new DailyCheckIn(bot) }
}

test('check-in records a verified balance increase and marks the submission as executed', async () => {
    const { bot, activity } = fixture({
        code: 0,
        response: { balance: 105, activity: { p: 5, type: 103 }, isDuplicate: false }
    })
    await activity.doDailyCheckIn()
    assert.equal(activity.executed, true)
    assert.equal(bot.userData.currentPoints, 105)
    assert.equal(bot.userData.gainedPoints, 5)
})

test('check-in without an app token does not submit or require an activity gap', async () => {
    const { bot, activity } = fixture({})
    bot.accessToken = ''
    bot.http.request = () => assert.fail('must not submit without an app token')
    await activity.doDailyCheckIn()
    assert.equal(activity.executed, false)
})

test('duplicate check-in is successful without inventing new points', async () => {
    const { bot, activity, messages } = fixture({
        code: 0,
        response: { balance: 100, activity: { p: 0 }, isDuplicate: true }
    })
    await activity.doDailyCheckIn()
    assert.equal(bot.userData.currentPoints, 100)
    assert.equal(bot.userData.gainedPoints, 0)
    assert.ok(messages.some(row => row.level === 'info' && /isDuplicate=true/.test(row.message)))
})

test('duplicate check-in with an older response balance preserves the verified earnings baseline', async () => {
    const { bot, activity } = fixture({ code: 0, response: { balance: 100, isDuplicate: true } })
    bot.userData.currentPoints = 105
    bot.userData.gainedPoints = 5
    await activity.doDailyCheckIn()
    assert.equal(bot.userData.currentPoints, 105)
    assert.equal(bot.userData.gainedPoints, 5)
})

test('activity award with a stale response balance is confirmed by a fresh balance read', async () => {
    const { bot, activity } = fixture({ code: 0, response: { balance: 100, activity: { p: 5 } } }, { liveBalance: 105 })
    await activity.doDailyCheckIn()
    assert.equal(bot.userData.currentPoints, 105)
    assert.equal(bot.userData.gainedPoints, 5)
})

test('an activity award alone cannot manufacture a verified balance', async () => {
    const { bot, activity } = fixture({ code: 0, response: { activity: { p: 5 } } })
    await assert.rejects(activity.doDailyCheckIn(), /余额|到账/)
    assert.equal(bot.userData.currentPoints, 100)
    assert.equal(bot.userData.gainedPoints, 0)
})

test('unconfirmed and rejected check-ins propagate failure instead of reporting completion', async () => {
    for (const payload of [
        { code: 0, response: { balance: 100, activity: { p: 0 }, isDuplicate: false } },
        { code: 7, response: { balance: 105, activity: { p: 5 } } }
    ]) {
        const { activity, bot } = fixture(payload)
        await assert.rejects(activity.doDailyCheckIn(), /签到/)
        assert.equal(bot.userData.gainedPoints, 0)
    }
    const { activity } = fixture({}, { error: new Error('ECONNRESET') })
    await assert.rejects(activity.doDailyCheckIn(), /ECONNRESET/)
})
