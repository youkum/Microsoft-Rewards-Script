import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
function load(file, dependencies = {}) {
    const filename = path.join(root, file)
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
    }).outputText
    const exports = {}
    const nativeRequire = createRequire(filename)
    vm.runInNewContext(code, {
        exports,
        URL,
        Date,
        require: name => (Object.hasOwn(dependencies, name) ? dependencies[name] : nativeRequire(name))
    })
    return exports
}

const ReactFunc = load('src/browser/ReactFunc.ts').default
const { URLs } = load('src/constants/urls.ts')
const Util = load('src/util/Utils.ts', {
    './Humanize': { waitForQuietHours: () => assert.fail('test must not wait for quiet hours') }
}).default
const BrowserFunc = load('src/browser/BrowserFunc.ts', {
    '../constants/urls': { URLs },
    '../constants/userAgents': {},
    '../util/SessionStore': {
        loadSession: () => assert.fail('test must not read sessions'),
        saveStorageState: () => assert.fail('test must not write sessions')
    },
    '../util/Utils': { isBrowserClosedError: () => false },
    './FlyoutDashboard': load('src/browser/FlyoutDashboard.ts')
}).default
const { UrlReward } = load('src/functions/activities/api/UrlReward.ts', {
    '../../../constants/urls': { URLs },
    '../BaseActivity': load('src/functions/activities/BaseActivity.ts')
})

const dashboardTree =
    '["",{"children":["(nav)",{"children":["dashboard",{"children":["__PAGE__",{},null,null,0]},null,null,0]},null,null,0]},null,null,16]'
const dashboardHeader = encodeURIComponent(dashboardTree)

for (const [segment, json] of [
    ['dashboard', dashboardTree],
    [
        'earn',
        '["",{"children":["(nav)",{"children":["earn",{"children":["__PAGE__",{},null,null,0]},null,null,0]},null,null,0]},null,null,16]'
    ],
    [
        '中文/空 格?x="%"&#',
        '["",{"children":["(nav)",{"children":["中文/空 格?x=\\"%\\"&#",{"children":["__PAGE__",{},null,null,0]},null,null,0]},null,null,0]},null,null,16]'
    ]
]) {
    test(`pageRouterStateTree encodes the exact page tree bytes for ${segment}`, () => {
        const encoded = new ReactFunc({}).pageRouterStateTree(segment)
        assert.equal(encoded, encodeURIComponent(json))
        assert.equal(decodeURIComponent(encoded), json, 'encode the JSON exactly once')
    })
}

test('legacy refresh trees and dynamic quest trees keep their existing bytes', () => {
    const react = new ReactFunc({})
    for (const segment of ['earn', 'dashboard']) {
        const json = `["",{"children":["(nav)",{"children":["${segment}",{"children":["PAGE",{},null,null,4096]},null,null,4096]},null,null,4096]},null,null,4112]`
        assert.equal(react.routerStateTree(segment), encodeURIComponent(json))
    }
    const quest =
        '["",{"children":["(nav)",{"children":["earn",{"children":["quest",{"children":[["questId","cn-quest","d",null],{"children":["__PAGE__",{},null,null,0]},null,null,0]},null,null,0]},null,null,0]},null,null,0]},null,null,16]'
    assert.equal(react.questRouterStateTree('cn-quest'), encodeURIComponent(quest))
})

const success = { status: 200, headers: {}, data: '0:{"availablePoints":115}\n1:true\n' }
const rejected = { status: 403, headers: {}, data: '1:false\n' }
function harness(responses = [success], isMobile = false) {
    const requests = [],
        logs = [],
        repairs = []
    const cookie = (name, value) => ({ domain: '.bing.com', name, value, expires: -1, path: '/', secure: true })
    const offer = {
        offerId: 'cn-url-reward',
        hash: 'live-hash',
        title: 'Test reward',
        description: '',
        points: 15,
        promotionSubtype: null,
        destination: '',
        isCompleted: false,
        isPromotional: false,
        isLocked: false,
        unlockCriteria: null,
        date: null,
        activityType: null,
        reportable: true
    }
    const bot = {
        isMobile,
        config: { skipNonPointTasks: true },
        userData: { currentPoints: 100, gainedPoints: 7, geoLocale: 'CN', timezoneOffset: -480 },
        nextActions: { reportActivity: 'report-action' },
        nextRouterStateTree: 'bootstrap-tree-must-not-be-used',
        reactSnapshot: { offers: [offer], account: { availablePoints: null } },
        cookies: { desktop: [cookie('desktop', 'old')], mobile: [cookie('mobile', 'old')] },
        fingerprint: { headers: { 'User-Agent': 'router-state-test', Cookie: 'stale=1', cookie: 'stale=2' } },
        utils: new Util(),
        logger: Object.fromEntries(
            ['info', 'warn', 'debug', 'error'].map(level => [
                level,
                (mobile, marker, message) => logs.push({ level, mobile, marker, message })
            ])
        ),
        http: {
            request: async request => {
                requests.push(request)
                const response = responses[requests.length - 1]
                assert.ok(response, 'unexpected HTTP request')
                if (response instanceof Error) throw response
                return response
            }
        },
        refreshCurrentRewardsContext: async source => {
            repairs.push(source)
            return false
        }
    }
    bot.browser = { react: new ReactFunc(bot), func: new BrowserFunc(bot) }
    bot.browser.func.getCurrentPoints = () => assert.fail('response balance must avoid another balance request')
    return { bot, offer, requests, logs, repairs, reward: new UrlReward(bot) }
}

for (const isMobile of [false, true]) {
    test(`UrlReward sends the dashboard page tree through the real request entry (${isMobile ? 'mobile' : 'desktop'})`, async () => {
        const { bot, requests, logs, repairs, reward } = harness([success], isMobile)
        await reward.doUrlReward({ offerId: 'cn-url-reward', activityType: '42' })

        assert.equal(requests.length, 1)
        const request = requests[0]
        assert.equal(request.url, 'https://rewards.bing.com/dashboard')
        assert.equal(request.method, 'POST')
        assert.equal(request.headers.Referer, 'https://rewards.bing.com/dashboard')
        assert.equal(request.headers.Origin, 'https://rewards.bing.com')
        assert.equal(request.headers['Next-Router-State-Tree'], dashboardHeader)
        assert.equal(request.headers['Next-Action'], 'report-action')
        assert.equal(request.headers.Accept, 'text/x-component')
        assert.equal(request.headers['Content-Type'], 'text/plain;charset=UTF-8')
        assert.equal(request.headers.Cookie, `${isMobile ? 'mobile' : 'desktop'}=old`)
        assert.equal(request.headers.cookie, undefined)
        assert.deepEqual(JSON.parse(request.data), [
            'live-hash',
            42,
            { offerid: 'cn-url-reward', isPromotional: '$undefined', timezoneOffset: -480 }
        ])
        assert.equal(bot.userData.currentPoints, 115)
        assert.equal(bot.userData.gainedPoints, 22)
        assert.equal(bot.nextRouterStateTree, 'bootstrap-tree-must-not-be-used')
        assert.deepEqual(repairs, [])
        assert.ok(
            logs.some(log => log.level === 'info' && log.marker === 'URL-REWARD' && /pointsGained=15/.test(log.message))
        )
        assert.ok(logs.every(log => log.mobile === isMobile && log.marker === 'URL-REWARD'))
    })
}

for (const verified of [true, false]) {
    test(`UrlReward keeps the ${verified ? 'verified' : 'unverified'} balance fallback when the action omits a balance`, async () => {
        const { bot, requests, reward } = harness([{ status: 200, headers: {}, data: '1:true\n' }])
        bot.browser.func.getCurrentPoints = BrowserFunc.prototype.getCurrentPoints
        bot.browser.func.getDashboardData = async () => ({
            dataQuality: { balance: verified },
            dashboard: { userStatus: { availablePoints: verified ? 115 : 9999 } }
        })
        bot.browser.func.getPointsFromBrowserPage = async () => null

        await reward.doUrlReward({ offerId: 'cn-url-reward' })

        assert.equal(requests.length, 1)
        assert.equal(bot.userData.currentPoints, verified ? 115 : 100)
        assert.equal(bot.userData.gainedPoints, verified ? 22 : 7)
    })
}

test('UrlReward preserves a verified zero response balance without another balance request', async () => {
    const { bot, requests, logs, repairs, reward } = harness([
        { ...success, data: '0:{"availablePoints":0}\n1:true\n' }
    ])
    await reward.doUrlReward({ offerId: 'cn-url-reward' })
    assert.equal(requests.length, 1)
    assert.equal(bot.userData.gainedPoints, 7)
    assert.deepEqual(repairs, [])
    assert.ok(logs.every(log => log.level !== 'error'))
    assert.ok(logs.some(log => log.level === 'debug' && /currentBalance=0/.test(log.message)))
})

test('UrlReward retries an unacknowledged request with refreshed action, offer hash and cookies', async () => {
    const { bot, offer, requests, logs, repairs, reward } = harness([rejected, success])
    bot.refreshCurrentRewardsContext = async source => {
        repairs.push(source)
        bot.nextActions.reportActivity = 'refreshed-action'
        bot.cookies.desktop[0].value = 'fresh'
        offer.hash = 'refreshed-hash'
        return true
    }

    await reward.doUrlReward({ offerId: 'cn-url-reward' })

    assert.deepEqual(repairs, ['URL-REWARD:cn-url-reward'])
    assert.equal(requests.length, 2)
    assert.ok(requests.every(request => request.headers['Next-Router-State-Tree'] === dashboardHeader))
    assert.equal(requests[0].headers.Cookie, 'desktop=old')
    assert.equal(requests[1].headers.Cookie, 'desktop=fresh')
    assert.equal(requests[1].headers['Next-Action'], 'refreshed-action')
    assert.equal(JSON.parse(requests[1].data)[0], 'refreshed-hash')
    assert.equal(JSON.parse(requests[1].data)[1], 11, 'preserve the activity type default')
    assert.equal(bot.userData.currentPoints, 115)
    assert.equal(bot.userData.gainedPoints, 22, 'credit the successful retry only once')
    assert.ok(logs.some(log => log.marker === 'URL-REWARD' && /重试一次 UrlReward/.test(log.message)))
})

for (const response of [rejected, new Error('test transport failure')]) {
    test(`UrlReward attempts session repair at most once after ${response instanceof Error ? 'a transport error' : 'rejection'}`, async () => {
        const { bot, requests, repairs, reward } = harness([response, response])
        bot.browser.func.getCurrentPoints = async () => 100
        bot.refreshCurrentRewardsContext = async source => {
            repairs.push(source)
            return true
        }

        await reward.doUrlReward({ offerId: 'cn-url-reward' })

        assert.deepEqual(repairs, ['URL-REWARD:cn-url-reward'])
        assert.equal(requests.length, 2)
        assert.equal(bot.userData.currentPoints, 100)
        assert.equal(bot.userData.gainedPoints, 7)
    })
}
