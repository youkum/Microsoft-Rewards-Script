import assert from 'node:assert/strict'
import test from 'node:test'

import {
    buildSingleAccountEnv,
    buildExcludedAccountsEnv,
    buildSelectedAccountsEnv,
    getRetryAccounts,
    mergeAccountStats
} from './accounts.js'

test('selected accounts keep configuration order, deduplicate slots and isolate credentials', () => {
    const source = {
        ACCOUNT_2_EMAIL: 'first@example.test',
        ACCOUNT_2_PASSWORD: 'first-password',
        ACCOUNT_7_EMAIL: 'second@example.test',
        ACCOUNT_7_PROXY_URL: 'http://example.test',
        ACCOUNT_10_EMAIL: 'third@example.test',
        ACCOUNT_10_PASSWORD: 'third-password'
    }
    const { env, selectedAccounts } = buildSelectedAccountsEnv([10, 2, 10], source)
    assert.deepEqual(selectedAccounts, [
        { index: 2, email: source.ACCOUNT_2_EMAIL },
        { index: 10, email: source.ACCOUNT_10_EMAIL }
    ])
    assert.equal(env.ACCOUNTS_FILTERED, 'true')
    assert.equal(env.ACCOUNT_1_PASSWORD, 'first-password')
    assert.equal(env.ACCOUNT_2_EMAIL, 'third@example.test')
    assert.equal(env.ACCOUNT_2_PASSWORD, 'third-password')
    assert.equal(env.ACCOUNT_7_EMAIL, '')
    assert.equal(env.ACCOUNT_7_PROXY_URL, '')
    assert.equal(env.ACCOUNT_10_EMAIL, '')
    for (const invalid of [[], null, {}, 2, [0], [-1], [1.5], ['2'], [true], [null], [99], [2, 99]]) {
        assert.throws(() => buildSelectedAccountsEnv(invalid, source), { code: 'BAD_REQUEST' })
    }
})

test('retry includes failed and unfinished accounts by current email identity, skipping success and maintenance', () => {
    const record = {
        mode: 'tasks',
        accounts: [
            { email: 'ok@example.test', success: true },
            { email: 'failed@example.test', success: false },
            { email: 'waiting@example.test', success: null },
            { email: 'deleted@example.test', success: false }
        ]
    }
    const current = [
        { index: 1, email: 'replacement@example.test' },
        { index: 5, email: 'FAILED@example.test' },
        { index: 7, email: 'ok@example.test' },
        { index: 8, email: 'waiting@example.test' }
    ]
    assert.deepEqual(getRetryAccounts(record, current), [current[1], current[3]])
    assert.deepEqual(getRetryAccounts({ ...record, mode: 'login' }, current), [])
    assert.deepEqual(getRetryAccounts(null, current), [])
})

test('buildSingleAccountEnv isolates selected account to slot 1 and sets ACCOUNTS_FILTERED', () => {
    const mockEnv = {
        ACCOUNT_1_EMAIL: 'acc1@test.com',
        ACCOUNT_1_PASSWORD: 'pw1',
        ACCOUNT_2_EMAIL: 'acc2@test.com',
        ACCOUNT_2_PASSWORD: 'pw2',
        ACCOUNT_3_EMAIL: 'acc3@test.com',
        ACCOUNT_3_PASSWORD: 'pw3'
    }

    const res = buildSingleAccountEnv(2, mockEnv)
    assert.equal(res.account.email, 'acc2@test.com')
    assert.equal(res.account.index, 2)
    assert.equal(res.env.ACCOUNTS_FILTERED, 'true')
    assert.equal(res.env.ACCOUNT_1_EMAIL, 'acc2@test.com')
    assert.equal(res.env.ACCOUNT_1_PASSWORD, 'pw2')
    assert.equal(res.env.ACCOUNT_2_EMAIL, '')
    assert.equal(res.env.ACCOUNT_3_EMAIL, '')
})

test('mergeAccountStats aggregates history once per account and omits the internal email key', () => {
    const accounts = [
        { index: 1, email: 'acc1@test.com', emailKey: 'acc1@test.com' },
        { index: 2, email: 'acc2@test.com', emailKey: 'acc2@test.com' }
    ]
    const runs = [
        {
            startedAt: '2026-11-16T10:00:00.000Z',
            accounts: [
                { email: 'acc1@test.com', collected: 20, success: true, streakProtection: true },
                { email: 'acc2@test.com', collected: 5, success: true }
            ]
        },
        {
            startedAt: '2026-11-15T10:00:00.000Z',
            accounts: [
                { email: 'acc1@test.com', collected: 10, success: false },
                { email: 'acc2@test.com', collected: 7, success: true, edgeBrowsing: 3 }
            ]
        }
    ]

    const [first, second] = mergeAccountStats(accounts, runs)
    assert.equal(first.runs, 2)
    assert.equal(first.totalCollected, 30)
    assert.equal(first.successStreak, 1)
    assert.equal(first.streakProtection, true)
    assert.equal(first.lastCollected, 20)
    assert.equal('emailKey' in first, false)
    assert.equal(second.runs, 2)
    assert.equal(second.totalCollected, 12)
    assert.equal(second.successStreak, 2)
    assert.equal(second.edgeBrowsing, 3)
})

test('buildExcludedAccountsEnv filters accounts and sets ACCOUNTS_FILTERED', () => {
    const mockEnv = {
        ACCOUNT_1_EMAIL: 'acc1@test.com',
        ACCOUNT_1_PASSWORD: 'pw1',
        ACCOUNT_2_EMAIL: 'acc2@test.com',
        ACCOUNT_2_PASSWORD: 'pw2',
        ACCOUNT_3_EMAIL: 'acc3@test.com',
        ACCOUNT_3_PASSWORD: 'pw3'
    }

    const res = buildExcludedAccountsEnv([2], mockEnv)
    assert.equal(res.env.ACCOUNTS_FILTERED, 'true')
    assert.equal(res.env.ACCOUNT_1_EMAIL, 'acc1@test.com')
    assert.equal(res.env.ACCOUNT_2_EMAIL, 'acc3@test.com')
    assert.equal(res.env.ACCOUNT_3_EMAIL, '')
    assert.deepEqual(res.excludedAccounts, [{ index: 2, email: 'acc2@test.com' }])
    assert.deepEqual(res.includedAccounts, [
        { index: 1, email: 'acc1@test.com' },
        { index: 3, email: 'acc3@test.com' }
    ])
})
test('lifetime stats merge one account when email casing changes', () => {
    const accounts = [{ index: 1, email: 'User@Example.test', emailKey: 'USER@EXAMPLE.TEST' }]
    const runs = [
        {
            endedAt: '2026-12-02T10:00:00.000Z',
            accounts: [{ email: 'user@example.test', collected: 15, success: true }]
        },
        {
            endedAt: '2026-12-01T10:00:00.000Z',
            accounts: [{ email: 'User@Example.test', collected: 10, success: true }]
        }
    ]
    const [stats] = mergeAccountStats(accounts, runs)
    assert.equal(stats.runs, 2)
    assert.equal(stats.totalCollected, 25)
    assert.equal(stats.successStreak, 2)
})
