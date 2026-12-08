import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import ms from 'ms'
import semver from 'semver'
import ts from 'typescript'
import { z } from 'zod'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sendKey = randomUUID()

// Transpile real modules in memory; dependencies are explicit so HTTP cannot reach the network.
function load(file, dependencies = {}, globals = {}) {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
    }).outputText
    const exports = {}
    vm.runInNewContext(compiled, {
        exports,
        URL,
        setTimeout,
        clearTimeout,
        require(name) {
            if (Object.hasOwn(dependencies, name)) return dependencies[name]
            throw new Error(`Unexpected dependency: ${name}`)
        },
        ...globals
    })
    return exports
}

const { ConfigSchema, validateConfig } = load('src/util/Validator.ts', {
    zod: { z },
    ms,
    semver,
    '../../package.json': { engines: { node: '>=24' } },
    './Locale': load('src/util/Locale.ts'),
    './Proxy': load('src/util/Proxy.ts')
})
const config = JSON.parse(fs.readFileSync(path.join(root, 'config.example.json'), 'utf8'))
function withServerChan(serverchan) {
    return { ...config, webhook: { ...config.webhook, serverchan } }
}

function serverChanModule(httpRequest = async () => ({ status: 200, data: { code: 0 } })) {
    const requests = []
    const warnings = []
    const tasks = []
    let options
    class Queue {
        constructor(config) {
            options = config
        }
        add(task) {
            return new Promise((resolve, reject) => {
                tasks.push(() => Promise.resolve().then(task).then(resolve, reject))
            })
        }
    }
    const module = load(
        'src/logging/ServerChan.ts',
        {
            '../util/Http': {
                httpRequest: async request => {
                    requests.push(request)
                    return httpRequest(request)
                }
            },
            'p-queue': Queue,
            './Queue': load('src/logging/Queue.ts')
        },
        { console: { warn: (...args) => warnings.push(args) } }
    )
    return {
        ...module,
        requests,
        warnings,
        tasks,
        options,
        async drain() {
            while (tasks.length) await tasks.shift()()
        }
    }
}

test('ServerChan configuration survives validation with optional enabled and title fields', () => {
    for (const serverchan of [
        { sendKey },
        { sendKey, enabled: true, title: 'Daily summary' },
        { sendKey, enabled: false }
    ]) {
        const parsed = validateConfig(withServerChan(serverchan)).webhook.serverchan
        assert.ok(parsed, 'validation must retain ServerChan configuration')
        assert.ok(parsed.sendKey === sendKey, 'validation must preserve the send key')
        assert.equal(parsed.enabled, serverchan.enabled)
        assert.equal(parsed.title, serverchan.title)
    }
})

test('ServerChan remains optional and rejects missing keys or invalid field types', () => {
    const legacy = withServerChan(undefined)
    delete legacy.webhook.serverchan
    assert.equal(ConfigSchema.parse(legacy).webhook.serverchan, undefined)
    assert.equal(ConfigSchema.safeParse(withServerChan({ sendKey: '' })).success, true)
    for (const serverchan of [
        {},
        { enabled: false },
        { sendKey: 123 },
        { sendKey, enabled: 'true' },
        { sendKey, title: 123 },
        null,
        []
    ]) {
        assert.equal(ConfigSchema.safeParse(withServerChan(serverchan)).success, false)
    }
})

test('ServerChan sends the validated configuration through the existing queue to the current endpoint', async () => {
    for (const [title, expectedTitle] of [
        ['Daily summary', 'Daily summary'],
        [undefined, 'Microsoft-Rewards-Script'],
        ['', '']
    ]) {
        const module = serverChanModule()
        const parsed = validateConfig(withServerChan({ sendKey, enabled: true, title })).webhook.serverchan
        let settled = false
        const sending = module.sendServerChan(parsed, 'Synthetic summary').then(() => {
            settled = true
        })
        await Promise.resolve()
        assert.equal(module.tasks.length, 1, 'sending must be queued')
        assert.equal(module.requests.length, 0, 'HTTP must wait for the queue')
        assert.equal(settled, false, 'sending must wait for the queued request')
        assert.deepEqual(JSON.parse(JSON.stringify(module.options)), {
            interval: 1000,
            intervalCap: 2,
            carryoverConcurrencyCount: true
        })
        await module.drain()
        await sending
        assert.equal(module.requests.length, 1)
        const request = module.requests[0]
        assert.ok(request.url === `https://sctapi.ftqq.com/${sendKey}.send`, 'request must use the current endpoint')
        assert.equal(request.method, 'POST')
        assert.equal(request.headers['Content-Type'], 'application/json')
        assert.equal(request.timeout, 10000)
        assert.deepEqual(JSON.parse(JSON.stringify(request.data)), { title: expectedTitle, desp: 'Synthetic summary' })
        assert.equal(module.warnings.length, 0)
    }
})

test('ServerChan skips missing or empty keys without scheduling HTTP', async () => {
    const module = serverChanModule()
    for (const config of [undefined, {}, { sendKey: '' }]) {
        await module.sendServerChan(config, 'Synthetic summary')
    }
    assert.equal(module.tasks.length, 0)
    assert.equal(module.requests.length, 0)
    assert.equal(module.warnings.length, 0)
})

test('ServerChan warns on HTTP and network failures without exposing credentials or response bodies', async () => {
    const privateBody = randomUUID()
    const privateUrl = `https://sctapi.ftqq.com/${sendKey}.send`
    for (const status of [400, 401, 500, undefined, privateBody]) {
        const module = serverChanModule(async () => {
            throw Object.assign(new Error(`${sendKey} ${privateUrl} ${privateBody}`), {
                response: status === undefined ? undefined : { status, data: privateBody },
                config: { url: privateUrl }
            })
        })
        const sending = module.sendServerChan({ sendKey }, 'Synthetic summary')
        await module.drain()
        await sending
        assert.equal(module.requests.length, 1)
        assert.equal(module.tasks.length, 0)
        assert.equal(module.warnings.length, 1, 'failed sends must produce a warning')
        const warning = module.warnings[0]
        assert.ok(
            warning.every(value => typeof value === 'string'),
            'warnings must not include raw error objects'
        )
        const text = warning.join(' ')
        assert.ok(/ServerChan/i.test(text), 'warnings must identify the channel')
        assert.ok(/failed|失败/i.test(text), 'warnings must identify a failed send')
        assert.ok(!text.includes(sendKey), 'warnings must omit the send key')
        assert.ok(!text.includes('https://'), 'warnings must omit credential-bearing URLs')
        assert.ok(!text.includes(privateBody), 'warnings must omit response bodies')
    }
})

test('ServerChan keeps HTTP 429 silent and continues processing subsequent sends', async () => {
    let attempts = 0
    const module = serverChanModule(async () => {
        if (++attempts === 1) throw { response: { status: 429 } }
        return { status: 200, data: { code: 0 } }
    })
    const first = module.sendServerChan({ sendKey }, 'First summary')
    const second = module.sendServerChan({ sendKey }, 'Second summary')
    await module.drain()
    await Promise.all([first, second])
    assert.equal(module.requests.length, 2, '429 handling must not add retries or suppress the next send')
    assert.equal(module.requests[1].data.desp, 'Second summary')
    assert.equal(module.warnings.length, 0)
})
