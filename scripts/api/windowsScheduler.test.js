import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { matchesCronDate, WindowsScheduler } from './windowsScheduler.js'

test('matchesCronDate supports ranges, steps, lists, Sunday 0/7, and Vixie DOM/DOW rules', () => {
    // 2026-11-29 is a Sunday (dow = 0)
    const sun = new Date(2026, 10, 29, 7, 30, 0)
    assert.equal(matchesCronDate('30 7 * * *', sun), true)
    assert.equal(matchesCronDate('30 7 * * 7', sun), true)
    assert.equal(matchesCronDate('30 7 * * 0', sun), true)
    assert.equal(matchesCronDate('30 7 * * 1-5', sun), false)
    assert.equal(matchesCronDate('*/15 6-8/1 * 11 *', sun), true)
    assert.equal(matchesCronDate('0,30 7,22 29 * 1', sun), true) // Vixie: DOM=29 matches even though DOW=1 doesn't
    assert.equal(matchesCronDate('0,30 7,22 28 * 1', sun), false)
})

test('WindowsScheduler triggers once per matching minute and respects skipIfRunning and excluded accounts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mrs-win-sched-'))
    try {
        fs.mkdirSync(path.join(dir, 'config'), { recursive: true })
        fs.writeFileSync(
            path.join(dir, 'config', 'accounts.env'),
            'ACCOUNT_1_EMAIL=a@example.com\nACCOUNT_2_EMAIL=b@example.com\n',
            'utf8'
        )
        const prevDataDir = process.env.MRS_DATA_DIR
        process.env.MRS_DATA_DIR = dir
        try {
            let current = new Date(2026, 10, 26, 7, 0, 5)
            const started = []
            const notes = []
            let state = 'idle'
            const pm = {
                getStatus: () => ({ state }),
                start: overrides => {
                    started.push(overrides)
                    state = 'running'
                    return { pid: 1234 }
                },
                note: (level, message) => notes.push({ level, message })
            }
            const scheduler = new WindowsScheduler({
                dataRoot: dir,
                pm,
                now: () => current
            })
            scheduler.apply({
                enabled: true,
                cron: '0 7 * * *',
                skipIfRunning: true,
                excludedAccountIndexes: [2],
                timezone: 'Asia/Shanghai'
            })

            assert.equal(scheduler.tick(), true)
            assert.equal(started.length, 1)
            assert.equal(started[0].env.ACCOUNT_1_EMAIL, 'a@example.com')
            assert.equal(started[0].env.ACCOUNT_2_EMAIL, '')
            assert.deepEqual(started[0].accounts, [{ index: 1, email: 'a@example.com' }])

            // Same minute does not fire again.
            current = new Date(2026, 10, 26, 7, 0, 35)
            assert.equal(scheduler.tick(), false)
            assert.equal(started.length, 1)

            // Next matching day skips if still running.
            current = new Date(2026, 10, 27, 7, 0, 5)
            assert.equal(scheduler.tick(), false)
            assert.ok(notes.some(n => n.message.includes('跳过')))

            // Fires once idle on next matching minute.
            state = 'idle'
            current = new Date(2026, 10, 28, 7, 0, 5)
            assert.equal(scheduler.tick(), true)
            assert.equal(started.length, 2)
        } finally {
            if (prevDataDir === undefined) delete process.env.MRS_DATA_DIR
            else process.env.MRS_DATA_DIR = prevDataDir
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})
