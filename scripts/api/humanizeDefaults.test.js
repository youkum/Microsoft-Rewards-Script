import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const require = createRequire(import.meta.url)
require('ts-node/register/transpile-only')
const { ConfigSchema, validateConfig } = require('../../src/util/Validator.ts')
const example = require('../../config.example.json')

test('new installations and legacy configurations without a humanize section enable the policy', () => {
    assert.equal(example.humanize.enabled, true)
    const config = structuredClone(example)
    delete config.humanize
    for (const result of [validateConfig(config), ConfigSchema.parse(config)]) {
        assert.equal(result.humanize.enabled, true)
        assert.deepEqual(result.humanize.searchTargetRatio, { min: 0.85, max: 1 })
        assert.deepEqual(result.humanize.readToEarnArticles, { min: 7, max: 10 })
    }
})

test('explicitly disabled humanize and custom policy values survive validation', () => {
    const config = structuredClone(example)
    config.humanize = {
        enabled: false,
        skipWhenCompletedToday: true,
        quietHours: [],
        searchTargetRatio: { min: 0.9, max: 0.95 },
        readToEarnArticles: { min: 8, max: 9 }
    }
    for (const result of [validateConfig(config), ConfigSchema.parse(config)]) {
        assert.deepEqual(result.humanize, config.humanize)
    }
})

test('partially configured policy uses enabled defaults without replacing explicit limits', () => {
    const config = structuredClone(example)
    config.humanize = { quietHours: [], readToEarnArticles: { min: 9, max: 9 } }
    const result = validateConfig(config)
    assert.equal(result.humanize.enabled, true)
    assert.equal(result.humanize.skipWhenCompletedToday, false)
    assert.deepEqual(result.humanize.quietHours, [])
    assert.deepEqual(result.humanize.readToEarnArticles, { min: 9, max: 9 })
})
