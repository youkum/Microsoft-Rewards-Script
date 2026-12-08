import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
const { migrateWindowsTiming } = require('../main/windowsTiming.cjs')
const example = require('../../config.example.json')

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrs-windows-timing-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    fs.mkdirSync(path.join(dir, 'config'))
    fs.mkdirSync(path.join(dir, 'sessions'))
    const config = structuredClone(example)
    config.headless = true
    config.clusters = 2
    config.accountDelay = { min: '5min', max: '7min' }
    config.searchSettings.parallelSearching = true
    config.searchSettings.searchDelay = { min: '6min', max: '12min' }
    config.searchSettings.readDelay = { min: '6min', max: '11min' }
    config.webhook.pushplus.token = 'synthetic-notification-token'
    config.workers.doMobileSearch = false
    config.customSetting = { keep: true }
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config))
    for (const [file, value] of Object.entries({
        '.env': 'ACCOUNT_1_PASSWORD=synthetic-password\n',
        'config/accounts.env': 'ACCOUNT_4_PROXY_URL=socks5://proxy.example\n',
        'config/run-history.json': '{"runs":[{"collected":100}]}',
        'config/points-history.jsonl': '{"collected":100}\n',
        'config/schedule.json': '{"enabled":true,"cron":"0 7 * * *"}',
        'sessions/sessions.db': 'synthetic-session-bytes'
    })) {
        fs.writeFileSync(path.join(dir, file), value)
    }
    return { dir, config, configPath: path.join(dir, 'config.json') }
}

test('Windows upgrade aligns task timing and preserves accounts, sessions and unrelated settings', t => {
    const { dir, config, configPath } = fixture(t)
    const protectedPaths = [
        '.env',
        ...fs.readdirSync(path.join(dir, 'config')).map(n => `config/${n}`),
        'sessions/sessions.db'
    ]
    const before = protectedPaths.map(file => fs.readFileSync(path.join(dir, file)))
    const originalConfig = fs.readFileSync(configPath)

    assert.equal(migrateWindowsTiming(dir).applied, true)
    const updated = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    const expected = structuredClone(config)
    expected.clusters = 1
    expected.accountDelay = { min: '1min', max: '3min' }
    expected.searchSettings.parallelSearching = false
    expected.searchSettings.searchDelay = { min: '15sec', max: '35sec' }
    expected.searchSettings.readDelay = { min: '30sec', max: '75sec' }
    assert.deepEqual(updated, expected)
    assert.deepEqual(fs.readFileSync(`${configPath}.bak`), originalConfig)
    protectedPaths.forEach((file, i) => assert.deepEqual(fs.readFileSync(path.join(dir, file)), before[i], file))
})

test('Windows timing migration runs once and preserves later user edits', t => {
    const { dir, configPath } = fixture(t)
    assert.equal(migrateWindowsTiming(dir).applied, true)
    const custom = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    custom.searchSettings.searchDelay = { min: '2min', max: '4min' }
    fs.writeFileSync(configPath, JSON.stringify(custom))
    const before = fs.readFileSync(configPath)
    assert.equal(migrateWindowsTiming(dir).applied, false)
    assert.deepEqual(fs.readFileSync(configPath), before)
})

test('invalid Windows configuration is left untouched and can be retried after repair', t => {
    const { dir, configPath } = fixture(t)
    fs.writeFileSync(configPath, '{invalid json')
    assert.throws(() => migrateWindowsTiming(dir))
    assert.equal(fs.readFileSync(configPath, 'utf8'), '{invalid json')
    fs.writeFileSync(configPath, JSON.stringify(example))
    assert.equal(migrateWindowsTiming(dir).applied, true)
})
