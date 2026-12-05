import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { accountIndexesFromEnv, envStrFrom, normalizeGeoLocale, normalizeLanguageCode } from '../env.js'
import { getDataRoot, getProjectRoot } from './lib.js'
import { getMergedAccountEnv } from './envStore.js'

const apiDir = path.dirname(fileURLToPath(import.meta.url))

// Default source: .env overlaid by the WebUI-managed config/accounts.env
// (block-level per slot), so account CRUD takes effect without a restart.
function defaultSourceEnv() {
    return getMergedAccountEnv(getDataRoot(getProjectRoot(apiDir)))
}

function sanitizeProxyUrl(value) {
    try {
        const url = new URL(value)
        url.username = ''
        url.password = ''
        return url.toString().replace(/\/$/, '')
    } catch {
        return value.replace(/^(?:[^/@\s]+@|([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@)/i, '$1')
    }
}

export function loadAccounts(sourceEnv = defaultSourceEnv()) {
    const accounts = []

    for (const i of accountIndexesFromEnv(sourceEnv)) {
        const email = envStrFrom(sourceEnv, `ACCOUNT_${i}_EMAIL`)
        if (!email) continue

        const proxyUrl = envStrFrom(sourceEnv, `ACCOUNT_${i}_PROXY_URL`)
        accounts.push({
            index: i,
            email,
            emailKey: email, // internal history join key; removed before returning the response
            geoLocale: normalizeGeoLocale(envStrFrom(sourceEnv, `ACCOUNT_${i}_GEO_LOCALE`) ?? 'auto'),
            langCode: normalizeLanguageCode(envStrFrom(sourceEnv, `ACCOUNT_${i}_LANG_CODE`) ?? 'en'),
            hasRecoveryEmail: Boolean(envStrFrom(sourceEnv, `ACCOUNT_${i}_RECOVERY_EMAIL`)),
            hasTotp: Boolean(envStrFrom(sourceEnv, `ACCOUNT_${i}_TOTP_SECRET`)),
            hasPassword: Boolean(envStrFrom(sourceEnv, `ACCOUNT_${i}_PASSWORD`)),
            saveFingerprint: {
                mobile: ['1', 'true', 'yes', 'on'].includes(
                    (envStrFrom(sourceEnv, `ACCOUNT_${i}_SAVE_FINGERPRINT_MOBILE`) ?? '').toLowerCase()
                ),
                desktop: ['1', 'true', 'yes', 'on'].includes(
                    (envStrFrom(sourceEnv, `ACCOUNT_${i}_SAVE_FINGERPRINT_DESKTOP`) ?? '').toLowerCase()
                )
            },
            proxy: proxyUrl
                ? {
                      url: sanitizeProxyUrl(proxyUrl),
                      port: envStrFrom(sourceEnv, `ACCOUNT_${i}_PROXY_PORT`) ?? null,
                      http: ['1', 'true', 'yes', 'on'].includes(
                          (envStrFrom(sourceEnv, `ACCOUNT_${i}_PROXY_HTTP`) ?? '').toLowerCase()
                      ),
                      hasCredentials: Boolean(
                          envStrFrom(sourceEnv, `ACCOUNT_${i}_PROXY_USERNAME`) &&
                          envStrFrom(sourceEnv, `ACCOUNT_${i}_PROXY_PASSWORD`)
                      )
                  }
                : null
        })
    }
    return accounts
}

export function buildSingleAccountEnv(accountIndex, sourceEnv = defaultSourceEnv()) {
    const index = Number(accountIndex)
    if (!Number.isSafeInteger(index) || index < 1) {
        const err = new Error('`accountIndex` must be a positive integer.')
        err.code = 'BAD_REQUEST'
        throw err
    }

    const selectedPrefix = `ACCOUNT_${index}_`
    const selected = Object.entries(sourceEnv).filter(([key]) => key.startsWith(selectedPrefix))
    const email = envStrFrom(sourceEnv, `${selectedPrefix}EMAIL`)
    if (!email) {
        const err = new Error(`ACCOUNT_${index} is not configured.`)
        err.code = 'BAD_REQUEST'
        throw err
    }

    const env = {
        ACCOUNTS_FILTERED: 'true'
    }

    for (const key of Object.keys(sourceEnv)) {
        if (/^ACCOUNT_\d+_/.test(key)) env[key] = ''
    }

    for (const [key, value] of selected) {
        const suffix = key.slice(selectedPrefix.length)
        env[`ACCOUNT_1_${suffix}`] = value
    }

    return {
        env,
        account: { index, email }
    }
}

export function buildExcludedAccountsEnv(excludedAccountIndexes, sourceEnv = defaultSourceEnv()) {
    if (!Array.isArray(excludedAccountIndexes)) {
        const err = new Error('`excludedAccountIndexes` must be an array of positive integers.')
        err.code = 'BAD_REQUEST'
        throw err
    }

    const excluded = [...new Set(excludedAccountIndexes.map(Number))]
    if (excluded.some(index => !Number.isSafeInteger(index) || index < 1)) {
        const err = new Error('`excludedAccountIndexes` must contain only positive integers.')
        err.code = 'BAD_REQUEST'
        throw err
    }

    const accounts = loadAccounts(sourceEnv)
    const knownIndexes = new Set(accounts.map(account => account.index))
    const unknown = excluded.filter(index => !knownIndexes.has(index))
    if (unknown.length) {
        const err = new Error(
            `Unknown account slot${unknown.length === 1 ? '' : 's'}: ${unknown.map(index => `ACCOUNT_${index}`).join(', ')}.`
        )
        err.code = 'BAD_REQUEST'
        throw err
    }

    const excludedSet = new Set(excluded)
    const included = accounts.filter(account => !excludedSet.has(account.index))
    if (!included.length) {
        const err = new Error('A scheduled run cannot exclude every configured account.')
        err.code = 'BAD_REQUEST'
        throw err
    }

    const selection = buildSelectedAccountsEnv(
        included.map(account => account.index),
        sourceEnv
    )

    return {
        env: selection.env,
        excludedAccounts: accounts
            .filter(account => excludedSet.has(account.index))
            .map(({ index, email }) => ({ index, email })),
        includedAccounts: included.map(({ index, email }) => ({ index, email }))
    }
}

export function buildSelectedAccountsEnv(accountIndexes, sourceEnv = defaultSourceEnv()) {
    if (
        !Array.isArray(accountIndexes) ||
        !accountIndexes.length ||
        accountIndexes.some(index => !Number.isSafeInteger(index) || index < 1)
    ) {
        const err = new Error('`accountIndexes` must be a non-empty array of positive integers.')
        err.code = 'BAD_REQUEST'
        throw err
    }
    const indexes = new Set(accountIndexes)
    const accounts = loadAccounts(sourceEnv).filter(account => indexes.has(account.index))
    if (accounts.length !== indexes.size) {
        const err = new Error('`accountIndexes` contains an unconfigured account slot.')
        err.code = 'BAD_REQUEST'
        throw err
    }
    const env = { ACCOUNTS_FILTERED: 'true' }
    for (const key of Object.keys(sourceEnv)) {
        if (/^ACCOUNT_\d+_/.test(key)) env[key] = ''
    }
    accounts.forEach((account, position) => {
        const prefix = `ACCOUNT_${account.index}_`
        for (const [key, value] of Object.entries(sourceEnv)) {
            if (key.startsWith(prefix)) env[`ACCOUNT_${position + 1}_${key.slice(prefix.length)}`] = value
        }
    })
    return { env, selectedAccounts: accounts.map(({ index, email }) => ({ index, email })) }
}

// Match identity rather than old slot numbers: accounts can be edited between runs.
export function getRetryAccounts(record, accounts = loadAccounts()) {
    if (!record || record.mode === 'login') return []
    const emails = new Set(
        (record.accounts ?? [])
            .filter(account => typeof account?.email === 'string' && account.success !== true)
            .map(account => account.email.toLowerCase())
    )
    return accounts
        .filter(account => emails.has(account.email.toLowerCase()))
        .map(({ index, email }) => ({ index, email }))
}

export function mergeAccountStats(accounts, runs) {
    const normalizeEmail = value =>
        String(value ?? '')
            .trim()
            .toLowerCase()
    // Index history results once; callers may share the aggregation across accounts.
    const byEmail = new Map()
    for (const run of runs) {
        const when = run.endedAt || run.startedAt || null
        for (const acc of run.accounts || []) {
            const key = normalizeEmail(acc.email)
            if (!byEmail.has(key)) byEmail.set(key, [])
            byEmail.get(key).push({ ...acc, when })
        }
    }

    return accounts.map(a => {
        const results = byEmail.get(normalizeEmail(a.emailKey)) || [] // already most-recent-first
        const last = results[0] || null
        const streakProtection = results.find(result => result.streakProtection != null)?.streakProtection ?? null
        const edgeBrowsing = results.find(result => result.edgeBrowsing != null)?.edgeBrowsing ?? null

        let totalCollected = 0
        for (const r of results) totalCollected += r.collected || 0

        // Consecutive successes from the most recent run backwards.
        let successStreak = 0
        for (const r of results) {
            if (r.success === true) successStreak++
            else break
        }

        const { emailKey, ...safe } = a
        void emailKey
        return {
            ...safe,
            runs: results.length,
            totalCollected,
            successStreak,
            lastRunAt: last?.when ?? null,
            lastCollected: last?.collected ?? null,
            lastSuccess: last ? last.success : null,
            lastError: last?.error ?? null,
            streakProtection,
            edgeBrowsing
        }
    })
}
