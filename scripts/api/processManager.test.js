import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import * as processManagerModule from './processManager.js'

const { ProcessManager } = processManagerModule
import { getRetryAccounts } from './accounts.js'

test('process exit retains successful accounts and exposes failed, interrupted and never-started accounts for retry', async () => {
    const accounts = [1, 2, 3, 4].map(index => ({ index, email: `account${index}@example.test` }))
    const lines = [
        '[12/3/2026, 10:00:00 AM] [account1] [INFO] MAIN [ACCOUNT-START] Starting account: account1@example.test | geoLocale: CN',
        '[12/3/2026, 10:00:01 AM] [account1] [INFO] MAIN [ACCOUNT-END] 账户完成: account1@example.test | 获得积分=12 | 原余额=100 | 现余额=112 | 持续秒数=1',
        '[12/3/2026, 10:00:02 AM] [account2] [ERROR] MAIN [ACCOUNT-ERROR] account2@example.test | error=login failed',
        '[12/3/2026, 10:00:03 AM] [account3] [INFO] MAIN [ACCOUNT-START] Starting account: account3@example.test | geoLocale: CN'
    ]
    const pm = new ProcessManager({
        command: process.execPath,
        args: ['-e', `console.log(${JSON.stringify(lines.join('\n'))}); process.exitCode = 1`]
    })
    const exited = once(pm, 'exit')
    pm.start({ accounts })
    await exited
    const history = pm.getHistory()[0]
    assert.equal(history.exit.code, 1)
    assert.equal(history.run.collected, 12)
    assert.equal(history.run.accounts[0].success, true)
    assert.equal(history.run.accounts[1].success, false)
    assert.equal(history.run.accounts[2].success, false)
    assert.match(history.run.accounts[2].error, /未完成/)
    assert.equal(history.run.accounts[3].started, false)
    assert.equal(history.run.accounts[3].success, null)
    assert.deepEqual(getRetryAccounts(history.run, accounts), accounts.slice(1))
    const points = pm.getPoints()
    assert.equal(points.finished, true)
    assert.equal(points.accountsCompleted, 3)
    assert.ok(points.accounts.every(account => !account.inProgress))
})
test('Windows taskkill reserves force termination for an explicit SIGKILL', () => {
    assert.equal(typeof processManagerModule.taskkillArgs, 'function')
    assert.deepEqual(processManagerModule.taskkillArgs(1234, 'SIGTERM'), ['/pid', '1234', '/T'])
    assert.deepEqual(processManagerModule.taskkillArgs(1234, 'SIGKILL'), ['/pid', '1234', '/T', '/F'])
})
