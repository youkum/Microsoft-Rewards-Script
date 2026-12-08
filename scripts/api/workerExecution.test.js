import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import * as crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const activityRoot = 'src/functions/activities/'
function load(file, dependencies = {}) {
    const filename = path.join(root, file)
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
    }).outputText
    const exports = {}
    vm.runInNewContext(
        code,
        {
            exports,
            URL,
            URLSearchParams,
            require: name => {
                assert.ok(Object.hasOwn(dependencies, name), `unexpected dependency: ${file} -> ${name}`)
                return dependencies[name]
            }
        },
        { filename }
    )
    return exports
}

const { BaseActivity } = load(`${activityRoot}BaseActivity.ts`)
const base = { '../BaseActivity': { BaseActivity } }
const { URLs } = load('src/constants/urls.ts')
const urls = { '../../../constants/urls': { URLs } }
const { PromotionActivityRunner } = load(`${activityRoot}rewards/PromotionActivityRunner.ts`, base)
const promotionDeps = { ...base, './PromotionActivityRunner': { PromotionActivityRunner } }
const { DailySet } = load(`${activityRoot}rewards/DailySet.ts`, promotionDeps)
const { MorePromotions } = load(`${activityRoot}rewards/MorePromotions.ts`, promotionDeps)
const { PunchCards } = load(`${activityRoot}rewards/PunchCards.ts`, { ...base, ...urls })
const { AppPromotions } = load(`${activityRoot}app/AppPromotions.ts`, base)
const { ActivateSearchPerk } = load(`${activityRoot}api/ActivateSearchPerk.ts`, base)
const appDeps = {
    ...base,
    ...urls,
    '../../../constants/userAgents': load('src/constants/userAgents.ts'),
    crypto
}
const { AppReward } = load(`${activityRoot}app/AppReward.ts`, appDeps)
const { UrlReward } = load(`${activityRoot}api/UrlReward.ts`, { ...base, ...urls })
const searchShared = load(`${activityRoot}search/SearchOnBingShared.ts`, { ...urls, fs, path })
const { SearchOnBing } = load(`${activityRoot}search/BrowserSearchOnBing.ts`, {
    ...base,
    ...urls,
    './SearchOnBingShared': searchShared
})
const { BingSearchApi } = load(`${activityRoot}experimental/BingSearchApi.ts`, { ...urls, crypto })
const { ApiSearchOnBing } = load(`${activityRoot}experimental/ApiSearchOnBing.ts`, {
    ...base,
    '../search/SearchOnBingShared': searchShared,
    './BingSearchApi': { BingSearchApi }
})
const { DailyCheckIn } = load(`${activityRoot}app/DailyCheckIn.ts`, appDeps)
const { ClaimReward } = load(`${activityRoot}api/ClaimReward.ts`, { ...base, ...urls })
const { ReadToEarn } = load(`${activityRoot}app/ReadToEarn.ts`, {
    ...appDeps,
    '../../../util/Humanize': { getReadToEarnArticleLimit: () => 2 }
})

class UnusedActivity {
    constructor() {
        assert.fail('unexpected activity outside the execution propagation tests')
    }
}
const wrapperSource = fs.readFileSync(path.join(root, 'src/functions/Activities.ts'), 'utf8')
const wrapperDeps = Object.fromEntries(
    [...wrapperSource.matchAll(/import \{ (\w+)(?: as \w+)? \} from '([^']+)'/g)].map(([, name, file]) => [
        file,
        { [name]: UnusedActivity }
    ])
)
const activities = {
    'rewards/DailySet': { DailySet },
    'rewards/MorePromotions': { MorePromotions },
    'rewards/PunchCards': { PunchCards },
    'app/DailyCheckIn': { DailyCheckIn },
    'app/AppPromotions': { AppPromotions },
    'app/AppReward': { AppReward },
    'app/ReadToEarn': { ReadToEarn },
    'api/ActivateSearchPerk': { ActivateSearchPerk },
    'api/UrlReward': { UrlReward },
    'search/BrowserSearchOnBing': { SearchOnBing },
    'experimental/ApiSearchOnBing': { ApiSearchOnBing },
    'api/ClaimReward': { ClaimReward }
}
for (const [file, exports] of Object.entries(activities)) wrapperDeps[`./activities/${file}`] = exports
const Activities = load('src/functions/Activities.ts', wrapperDeps).default
const today = '12/08/2026'
const promotion = (offerId = 'url-one', extra = {}) => ({
    offerId,
    title: offerId,
    name: offerId,
    promotionType: 'urlreward',
    complete: false,
    pointProgressMax: 10,
    priority: 1,
    attributes: {},
    ...extra
})
const dashboard = (extra = {}) => ({
    dataQuality: { activities: true },
    dashboard: { dailySetPromotions: {}, morePromotions: [], punchCards: [], ...extra }
})
const appData = (...attributes) => ({ response: { promotions: attributes.map(attributes => ({ attributes })) } })
const appOffer = { complete: 'false', offerid: 'app-one', type: 'sapphire' }
const child = (offerId = 'url-child', extra = {}) => ({
    offerId,
    hash: 'child-hash',
    points: 10,
    isCompleted: false,
    isLocked: false,
    isDisabled: false,
    reportable: true,
    ...extra
})
const parent = { offerId: 'parent', title: 'Parent quest', pointProgressMax: 10, complete: false }
const reportableOffer = { reportable: true, hash: 'live-hash', points: 10, isCompleted: false, isLocked: false }
function bot({ parents = [], children = [], live = reportableOffer, failSubmission = false } = {}) {
    const events = [],
        logs = []
    const b = {
        events,
        logs,
        isMobile: true,
        accessToken: 'test-token',
        mainMobilePage: { id: 'mobile', goto: async () => {} },
        mainDesktopPage: { id: 'desktop', goto: async () => {} },
        cookies: { desktop: [], mobile: [] },
        nextActions: { reportActivity: 'report-action' },
        userData: { currentPoints: 100, gainedPoints: 0, geoLocale: 'CN', langCode: 'zh-CN', timezoneOffset: -480 },
        config: {
            experimental: { apiSearchOnBing: false },
            activities: { urlReward: true, searchOnBing: true },
            workers: { doPunchCards: true },
            searchSettings: { readDelay: { min: 30, max: 60 } },
            autoClaimPunchcardRewards: true,
            skipNonPointTasks: true
        },
        refreshCurrentRewardsContext: async () => false,
        logger: Object.fromEntries(
            ['info', 'debug', 'warn', 'error'].map(level => [
                level,
                (_platform, tag, message) => logs.push({ level, tag, message })
            ])
        ),
        utils: {
            getFormattedDate: () => today,
            randomDelay: (min, max) => {
                events.push(['delay', min, max])
                return min
            },
            wait: async delay => {
                events.push(['wait', delay])
            }
        },
        http: {
            request: async request => {
                const payload = JSON.parse(request.data)
                events.push(['http', request.method, payload.attributes.offerid ?? payload.type])
                if (failSubmission) throw new Error('HTTP unavailable')
                return { status: 200, data: { response: { balance: 100, isDuplicate: payload.type === 103 } } }
            }
        },
        browser: {
            func: {
                getDashboardData: async () => dashboard(),
                getRewardsPageHtml: async url => url,
                ensureOffer: async () => live,
                getCurrentPoints: async () => 100,
                reportServerAction: async (actionId, args) => {
                    events.push(['report', actionId, args[2].offerid])
                    if (failSubmission) throw new Error('report unavailable')
                    return { status: 200, acknowledged: false }
                }
            },
            react: {
                snapshotQuestList: () => parents.map(parent => ({ ...parent })),
                snapshotQuestPage: () => children,
                questRouterStateTree: id => id,
                pageRouterStateTree: segment => `page-tree:${segment}`
            }
        }
    }
    b.activities = new Activities(b)
    return b
}

test('BaseActivity starts unexecuted and its protected marker records an attempted action', () => {
    class Example extends BaseActivity {
        submit() {
            this.markExecuted()
        }
    }
    const activity = new Example(bot())
    assert.equal(activity.executed, false)
    activity.submit()
    assert.equal(activity.executed, true)
})

test('all Activities wrappers return false for no work, including missing app tokens', async () => {
    const b = bot()
    b.accessToken = ''
    const calls = [
        () => b.activities.doDailySet(dashboard()),
        () => b.activities.doMorePromotions(dashboard()),
        () => b.activities.doPunchCardsMobile(dashboard()),
        () => b.activities.doPunchCardsDesktop(),
        () => b.activities.doActivateSearchPerk(dashboard()),
        () => b.activities.doReadToEarn(),
        () => b.activities.doDailyCheckIn(),
        () => b.activities.doAppPromotions(appData(appOffer))
    ]
    for (const call of calls) assert.equal(await call(), false)
    assert.deepEqual(b.events, [])
})

test('DailyCheckIn wrapper returns its real submission marker and preserves submission errors', async () => {
    const b = bot()
    assert.equal(await b.activities.doDailyCheckIn(), true)
    assert.deepEqual(b.events, [['http', 'POST', 103]])
    await assert.rejects(bot({ failSubmission: true }).activities.doDailyCheckIn(), /HTTP unavailable/)
})

test('daily set and more promotions preserve data quality failures', async () => {
    const b = bot()
    const data = { ...dashboard(), dataQuality: { activities: false } }
    await assert.rejects(b.activities.doDailySet(data), /每日任务数据不可用/)
    await assert.rejects(b.activities.doMorePromotions(data), /推广任务数据不可用/)
    assert.deepEqual(b.events, [])
})

test('completed, unsupported and disabled promotions stay unexecuted without any delays', async () => {
    const b = bot()
    b.config.activities.urlReward = b.config.activities.searchOnBing = false
    const pending = [promotion(), promotion('exploreonbing-one'), promotion('quiz', { promotionType: 'quiz' })]
    assert.equal(await b.activities.doDailySet(dashboard({ dailySetPromotions: { [today]: pending } })), false)
    assert.equal(await b.activities.doMorePromotions(dashboard({ morePromotions: pending })), false)
    assert.equal(
        await b.activities.doDailySet(
            dashboard({
                dailySetPromotions: {
                    [today]: [promotion('done', { complete: true }), promotion('zero', { pointProgressMax: 0 })]
                }
            })
        ),
        false
    )
    assert.deepEqual(b.events, [])
    assert.ok(b.logs.some(log => log.message.includes('配置中已禁用')))
    assert.ok(b.logs.some(log => log.level === 'warn' && log.message.includes('不支持的类型')))
})

test('nested runner propagates execution and waits only between actionable workers', async () => {
    for (const wrapper of ['doDailySet', 'doMorePromotions']) {
        const b = bot()
        b.config.activities.urlReward = false
        const items = [
            promotion('disabled-first'),
            promotion('exploreonbing-one'),
            promotion('disabled-middle'),
            promotion('quiz', { promotionType: 'quiz' }),
            promotion('exploreonbing-two'),
            promotion('disabled-last')
        ]
        const data = dashboard({ dailySetPromotions: { [today]: items }, morePromotions: items })
        assert.equal(await b.activities[wrapper](data), true)
        assert.deepEqual(b.events, [
            ['report', 'report-action', 'exploreonbing-one'],
            ['delay', 15000, 60000],
            ['wait', 15000],
            ['report', 'report-action', 'exploreonbing-two']
        ])
    }
})

test('runner propagates an attempted real reward request and keeps worker error handling', async () => {
    const b = bot({ failSubmission: true })
    const runner = new PromotionActivityRunner(b)
    await runner.run([promotion(), promotion('unsupported', { promotionType: 'quiz' })])
    assert.equal(runner.executed, true)
    assert.deepEqual(b.events, [['report', 'report-action', 'url-one']])
    assert.ok(b.logs.some(log => log.level === 'error' && log.message.includes('report unavailable')))
})

test('more promotions keeps actionable filtering and deduplication while propagating execution', async () => {
    const b = bot()
    assert.equal(
        await b.activities.doMorePromotions(
            dashboard({
                morePromotions: [
                    promotion(),
                    promotion('locked', { exclusiveLockedFeatureStatus: 'locked' }),
                    promotion('promotional', { attributes: { promotional: 'True' } })
                ],
                morePromotionsWithoutPromotionalItems: [promotion(), promotion('done', { complete: true })]
            })
        ),
        true
    )
    assert.deepEqual(b.events, [['report', 'report-action', 'url-one']])
})

test('app promotions skip invalid and completed entries, preserving gaps between submitted rewards', async () => {
    const b = bot()
    assert.equal(
        await b.activities.doAppPromotions(
            appData({ ...appOffer, complete: 'true' }, { ...appOffer, type: 'other' }, { ...appOffer, offerid: '' })
        ),
        false
    )
    assert.deepEqual(b.events, [])
    assert.equal(await b.activities.doAppPromotions(appData(appOffer, { ...appOffer, offerid: 'app-two' })), true)
    assert.deepEqual(b.events, [
        ['http', 'POST', 'app-one'],
        ['delay', 5000, 15000],
        ['wait', 5000],
        ['http', 'POST', 'app-two']
    ])
    const failed = bot({ failSubmission: true })
    assert.equal(await failed.activities.doAppPromotions(appData(appOffer)), true)
    assert.deepEqual(failed.events, [['http', 'POST', 'app-one']])
})

test('read to earn reports an attempted HTTP request even with no points or a request failure', async () => {
    for (const failSubmission of [false, true]) {
        const b = bot({ failSubmission })
        assert.equal(await b.activities.doReadToEarn(), true)
        assert.deepEqual(b.events, [['http', 'POST', 'ENUS_readarticle3_30points']])
        assert.equal(b.userData.currentPoints, 100)
    }
})

test('read to earn preserves the random interval after a submitted article earns points', async () => {
    const b = bot()
    let requests = 0
    b.http.request = async () => {
        b.events.push(['article', ++requests])
        return { status: 200, data: { response: { balance: 103 } } }
    }
    assert.equal(await b.activities.doReadToEarn(), true)
    assert.deepEqual(b.events, [
        ['article', 1],
        ['delay', 30, 60],
        ['wait', 30],
        ['article', 2]
    ])
    assert.equal(b.userData.currentPoints, 103)
    assert.equal(b.userData.gainedPoints, 3)
})

const perkData = () => dashboard({ promotionalItem: { offerId: 'optin_2x_search' } })
test('search perk only marks a real server action, preserving activation wait and error handling', async () => {
    for (const live of [null, { reportable: false }]) {
        const b = bot({ live })
        assert.equal(await b.activities.doActivateSearchPerk(perkData()), false)
        assert.deepEqual(b.events, [])
    }
    const missingAction = bot({ live: { reportable: true, hash: 'perk-hash' } })
    missingAction.nextActions = {}
    assert.equal(await missingAction.activities.doActivateSearchPerk(perkData()), false)
    assert.deepEqual(missingAction.events, [])
    for (const failSubmission of [false, true]) {
        const b = bot({ live: { reportable: true, hash: 'perk-hash' }, failSubmission })
        assert.equal(await b.activities.doActivateSearchPerk(perkData()), true)
        assert.deepEqual(
            b.events,
            failSubmission
                ? [['report', 'report-action', 'optin_2x_search']]
                : [
                      ['report', 'report-action', 'optin_2x_search'],
                      ['delay', 5000, 10000],
                      ['wait', 5000]
                  ]
        )
    }
})

test('punch cards skip unavailable, completed, disabled, search quota and manual claim items', async () => {
    const cases = [
        { parents: [{ ...parent, complete: true }] },
        { parents: [parent] },
        { parents: [parent], children: [child('disabled', { reportable: false, isDisabled: true })] },
        { parents: [parent], children: [child('search_3day')] },
        { parents: [parent], children: [child('claim-reward')], manualClaim: true },
        { parents: [parent], children: [child()], missingAction: true },
        { parents: [parent], children: [child('claim-reward')], missingAction: true },
        { parents: [parent], children: [child('url-nohash', { hash: null })] },
        { parents: [parent], children: [child('claim-nohash', { hash: null })] }
    ]
    for (const options of cases) {
        const b = bot(options)
        if (options.manualClaim) b.config.autoClaimPunchcardRewards = false
        if (options.missingAction) b.nextActions = {}
        assert.equal(await b.activities.doPunchCardsMobile(dashboard()), false)
        assert.equal(await b.activities.doPunchCardsDesktop(), false)
        assert.deepEqual(b.events, [])
    }
})

test('punch cards mark submitted children and claims, including caught server failures', async () => {
    for (const failSubmission of [false, true]) {
        for (const offerId of ['url-child', 'claim-reward']) {
            const b = bot({ parents: [parent], children: [child(offerId)], failSubmission })
            assert.equal(await b.activities.doPunchCardsMobile(dashboard()), true)
            assert.deepEqual(b.events, [
                ['report', 'report-action', offerId],
                ['delay', 5000, 15000],
                ['wait', 5000]
            ])
        }
    }
    const b = bot({ parents: [parent], children: [child()] })
    b.isMobile = false
    assert.equal(await b.activities.doPunchCardsDesktop(), true)
})

test('desktop punch card fetch failures and disabled workers do not count as execution', async () => {
    const b = bot({ parents: [parent], children: [child()] })
    b.config.workers.doPunchCards = false
    b.browser.func.getDashboardData = async () => assert.fail('disabled worker must not fetch dashboard')
    assert.equal(await b.activities.doPunchCardsDesktop(), false)
    b.config.workers.doPunchCards = true
    b.browser.func.getDashboardData = async () => {
        throw new Error('dashboard unavailable')
    }
    assert.equal(await b.activities.doPunchCardsDesktop(), false)
    assert.deepEqual(b.events, [])
    assert.ok(b.logs.some(log => log.message.includes('dashboard unavailable')))
})

test('real UrlReward preflight skips return false without invoking the submission hook', async () => {
    for (const live of [null, { ...reportableOffer, reportable: false }, { ...reportableOffer, points: 0 }]) {
        const b = bot({ live })
        assert.equal(
            await b.activities.doUrlReward(promotion(), () => assert.fail('skipped reward must not wait')),
            false
        )
        assert.equal(
            await b.activities.doDailySet(dashboard({ dailySetPromotions: { [today]: [promotion()] } })),
            false
        )
        assert.deepEqual(b.events, [])
    }
    const b = bot()
    b.nextActions = {}
    assert.equal(await b.activities.doUrlReward(promotion(), () => assert.fail('missing action must not wait')), false)
    assert.equal(await b.activities.doMorePromotions(dashboard({ morePromotions: [promotion()] })), false)
    assert.deepEqual(b.events, [])
})

test('real UrlReward mixture waits only at the next actual submission, never before skipped preflight', async () => {
    for (const wrapper of ['doDailySet', 'doMorePromotions']) {
        for (const twoSubmissions of [false, true]) {
            const b = bot()
            b.browser.func.ensureOffer = async id => {
                if (id === 'missing') return null
                if (id === 'completed') return { ...reportableOffer, reportable: false }
                if (id === 'zero') return { ...reportableOffer, points: 0 }
                return reportableOffer
            }
            const items = [
                'missing',
                'first',
                'completed',
                'zero',
                ...(twoSubmissions ? ['second'] : []),
                'missing'
            ].map(id => promotion(id))
            assert.equal(
                await b.activities[wrapper](
                    dashboard({
                        dailySetPromotions: { [today]: items },
                        morePromotions: items
                    })
                ),
                true
            )
            assert.deepEqual(
                b.events,
                twoSubmissions
                    ? [
                          ['report', 'report-action', 'first'],
                          ['delay', 15000, 60000],
                          ['wait', 15000],
                          ['report', 'report-action', 'second']
                      ]
                    : [['report', 'report-action', 'first']]
            )
        }
    }
})

test('real UrlReward marks before failed transport and calls its submission hook once across session retry', async () => {
    const b = bot({ failSubmission: true })
    b.refreshCurrentRewardsContext = async () => true
    const reward = new UrlReward(b)
    const report = b.browser.func.reportServerAction
    b.browser.func.reportServerAction = (...args) => {
        assert.equal(reward.executed, true, 'mark before the request can reject')
        return report(...args)
    }
    await reward.doUrlReward(promotion(), async () => {
        b.events.push(['before-submit'])
    })
    assert.equal(reward.executed, true)
    assert.deepEqual(b.events, [
        ['before-submit'],
        ['report', 'report-action', 'url-one'],
        ['report', 'report-action', 'url-one']
    ])
})

test('real SearchOnBing preserves action and hash preflight in browser and API paths', async () => {
    for (const api of [false, true]) {
        for (const options of [{ missingAction: true }, { live: null }, { live: { ...reportableOffer, hash: null } }]) {
            const b = bot(options)
            b.config.experimental.apiSearchOnBing = api
            if (options.missingAction) b.nextActions = {}
            const offer = promotion('exploreonbing-one')
            assert.equal(
                await b.activities.doSearchOnBing(offer, b.mainMobilePage, () =>
                    assert.fail('skipped search must not wait')
                ),
                false
            )
            assert.equal(await b.activities.doDailySet(dashboard({ dailySetPromotions: { [today]: [offer] } })), false)
            assert.deepEqual(b.events, [])
        }
        const missing = bot({ live: null })
        missing.config.experimental.apiSearchOnBing = api
        assert.equal(
            await missing.activities.doSearchOnBing(
                promotion('exploreonbing-fallback', { hash: 'dashboard-hash' }),
                missing.mainMobilePage
            ),
            true
        )
        assert.deepEqual(missing.events, [['report', 'report-action', 'exploreonbing-fallback']])
    }
})

test('real SearchOnBing continues searching with a hash regardless of live availability, reportability or points', async () => {
    for (const api of [false, true]) {
        for (const live of [
            null,
            { ...reportableOffer, hash: null },
            { ...reportableOffer, reportable: false },
            { ...reportableOffer, points: 0 }
        ]) {
            const b = bot({ live })
            b.config.experimental.apiSearchOnBing = api
            const offer = promotion('exploreonbing-contract', { hash: 'dashboard-hash' })
            const report = b.browser.func.reportServerAction
            b.browser.func.reportServerAction = async (actionId, args) => {
                assert.equal(args[0], live?.hash ?? 'dashboard-hash')
                return { ...(await report(actionId, args)), acknowledged: true }
            }
            b.browser.func.getDashboardData = async () =>
                dashboard({
                    userStatus: { availablePoints: 100 },
                    morePromotions: [{ ...offer, complete: true }]
                })
            b.browser.func.synchronizeActiveBrowserCookies = async () => {}
            b.utils.normalizeString = value => value
            b.utils.shuffleArray = values => values
            b.http.request = async request => {
                if (request.url === URLs.github.searchOnBingQueries) {
                    return { data: [{ title: offer.title, queries: ['contract query'] }] }
                }
                if (request.method === 'GET') {
                    b.events.push(['query', new URL(request.url).searchParams.get('q')])
                    return { data: `IG:"${'A'.repeat(32)}"`, headers: {} }
                }
                assert.equal(request.method, 'POST')
                assert.equal(new URL(request.url).pathname, '/rewardsapp/reportActivity')
                return { data: '', headers: {} }
            }
            const page = {
                goto: async () => {},
                locator: () => ({ isVisible: async () => true, waitFor: async () => {}, fill: async () => {} }),
                keyboard: {
                    type: async query => {
                        b.events.push(['query', query])
                    },
                    press: async () => {}
                },
                waitForLoadState: async () => {}
            }
            b.browser.utils = { ghostClick: async () => {} }
            assert.equal(
                await b.activities.doSearchOnBing(offer, page, async () => {
                    b.events.push(['before-submit'])
                }),
                true
            )
            assert.deepEqual(
                b.events.filter(event => ['before-submit', 'report', 'query'].includes(event[0])),
                [['before-submit'], ['report', 'report-action', 'exploreonbing-contract'], ['query', 'contract query']]
            )
        }
    }
})

test('real SearchOnBing activation failures still execute, without gaps before later skipped workers', async () => {
    for (const api of [false, true]) {
        const b = bot({ failSubmission: true })
        b.config.experimental.apiSearchOnBing = api
        b.browser.func.ensureOffer = async id => (id === 'exploreonbing-first' ? reportableOffer : null)
        const items = ['exploreonbing-missing', 'exploreonbing-first', 'exploreonbing-trailing'].map(id =>
            promotion(id)
        )
        assert.equal(await b.activities.doMorePromotions(dashboard({ morePromotions: items })), true)
        assert.deepEqual(b.events, [['report', 'report-action', 'exploreonbing-first']])
        assert.equal(await b.activities.doSearchOnBing(promotion('exploreonbing-first'), b.mainMobilePage), true)
    }
})

test('AppReward and ClaimReward wrappers return actual submission state after their own preflight', async () => {
    const b = bot()
    b.accessToken = ''
    assert.equal(await b.activities.doAppReward({ attributes: appOffer }), false)
    b.nextActions = {}
    assert.equal(await b.activities.doClaimReward(child('claim-reward'), 'parent'), false)
    b.nextActions = { reportActivity: 'report-action' }
    for (const item of [child('claim-reward', { hash: null }), child('claim-reward', { reportable: false })]) {
        assert.equal(await b.activities.doClaimReward(item, 'parent'), false)
    }
    assert.deepEqual(b.events, [])
    const failed = bot({ failSubmission: true })
    assert.equal(await failed.activities.doAppReward({ attributes: appOffer }), true)
    assert.equal(await failed.activities.doClaimReward(child('claim-reward'), 'parent'), true)
})

test('app promotion mixture does not wait when a later worker loses its access token', async () => {
    const b = bot()
    const request = b.http.request
    b.http.request = async options => {
        const response = await request(options)
        b.accessToken = ''
        return response
    }
    assert.equal(await b.activities.doAppPromotions(appData(appOffer, { ...appOffer, offerid: 'skipped' })), true)
    assert.deepEqual(b.events, [['http', 'POST', 'app-one']])
})
