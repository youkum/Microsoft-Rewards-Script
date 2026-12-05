import fs from 'fs'
import path from 'path'
import { parseEnvContent, isSecretEnvKey } from '../../scripts/credentialEnv.cjs'

import type { Account, AccountProxy, ConfigSaveFingerprint } from '../interface/Account'
import type { Config } from '../interface/Config'
import { validateAccounts, validateConfig } from './Validator'

let configCache: Config
let envLoaded = false

export function getProjectRoot(): string {
    const explicitApp = process.env.MRS_APP_DIR?.trim()
    if (explicitApp && fs.existsSync(path.join(explicitApp, 'package.json'))) return path.resolve(explicitApp)

    const cwd = process.cwd()
    if (fs.existsSync(path.join(cwd, 'package.json'))) return cwd

    let dir = __dirname
    while (dir !== path.parse(dir).root) {
        if (fs.existsSync(path.join(dir, 'package.json'))) return dir
        dir = path.dirname(dir)
    }

    return cwd
}

export function getDataRoot(): string {
    const explicitData = process.env.MRS_DATA_DIR?.trim()
    return explicitData ? path.resolve(explicitData) : getProjectRoot()
}

// Check dataRoot -> cwd -> root -> dist -> src
function resolveProjectFile(filename: string): string | undefined {
    const root = getProjectRoot()
    const dataRoot = getDataRoot()
    const candidates = [
        ...(process.env.MRS_DATA_DIR?.trim() ? [path.join(dataRoot, filename)] : []),
        path.join(process.cwd(), filename),
        path.join(root, filename),
        path.join(root, 'dist', filename),
        path.join(root, 'src', filename)
    ]
    return candidates.find(p => fs.existsSync(p))
}

function ensureEnvLoaded(): void {
    if (envLoaded) return
    envLoaded = true

    // Check root -> dist -> src (not in dist, but root)
    const envFile = resolveProjectFile('.env')
    if (envFile) {
        const raw = fs.readFileSync(envFile, 'utf-8')
        for (const { key, value } of parseEnvContent(raw)) {
            if (process.env[key] === undefined) {
                if (process.env.ACCOUNTS_FILTERED === 'true' && /^ACCOUNT_\d+_/.test(key)) {
                    continue
                }
                process.env[key] = value
            }
        }
    }

    applyAccountsEnvOverlay()
}

// Overlay the WebUI-managed account file (config/accounts.env): a slot defined
// there fully replaces the same ACCOUNT_<N>_* slot from .env, so accounts added
// from the embedded dashboard apply to every run (including cron-triggered ones
// in Docker) without touching this process's start environment.
function applyAccountsEnvOverlay(): void {
    if (process.env.ACCOUNTS_FILTERED === 'true') {
        return
    }

    const root = getProjectRoot()
    const dataRoot = getDataRoot()
    const candidates = [
        ...(process.env.MRS_DATA_DIR?.trim() ? [path.join(dataRoot, 'config', 'accounts.env')] : []),
        path.join(root, 'config', 'accounts.env'),
        path.join(process.cwd(), 'config', 'accounts.env')
    ]
    const accountsFile = candidates.find(p => fs.existsSync(p))
    if (!accountsFile) return

    const parsed = parseEnvContent(fs.readFileSync(accountsFile, 'utf-8')).filter(entry =>
        /^ACCOUNT_\d+_/.test(entry.key)
    )
    if (!parsed.length) return

    const webSlots = new Set(parsed.map(entry => /^ACCOUNT_(\d+)_/.exec(entry.key)?.[1] ?? ''))
    webSlots.delete('')

    for (const key of Object.keys(process.env)) {
        const slot = /^ACCOUNT_(\d+)_/.exec(key)?.[1]
        if (slot && webSlots.has(slot)) delete process.env[key]
    }
    for (const { key, value } of parsed) {
        process.env[key] = value
    }
}

function envStr(key: string): string | undefined {
    const v = process.env[key]
    if (v === undefined) return undefined
    if (isSecretEnvKey(key)) return v.length ? v : undefined
    const trimmed = v.trim()
    return trimmed.length ? trimmed : undefined
}

function envBool(key: string, fallback: boolean): boolean {
    const v = envStr(key)
    if (v === undefined) return fallback
    return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())
}

const deprecationWarned = new Set<string>()
function envBoolWithLegacy(primary: string, legacy: string, fallback: boolean): boolean {
    if (envStr(primary) !== undefined) return envBool(primary, fallback)
    if (envStr(legacy) !== undefined) {
        if (!deprecationWarned.has(legacy)) {
            deprecationWarned.add(legacy)
            console.warn(`[Accounts] ${legacy} is deprecated; rename it to ${primary}.`)
        }
        return envBool(legacy, fallback)
    }
    return fallback
}

function envInt(key: string, fallback: number): number {
    const v = envStr(key)
    if (v === undefined) return fallback
    const n = parseInt(v, 10)
    return Number.isFinite(n) ? n : fallback
}

function buildProxy(index: string): AccountProxy {
    return {
        proxyHttp: envBoolWithLegacy(`ACCOUNT_${index}_PROXY_HTTP`, `ACCOUNT_${index}_PROXY_AXIOS`, false),
        url: envStr(`ACCOUNT_${index}_PROXY_URL`) ?? '',
        port: envInt(`ACCOUNT_${index}_PROXY_PORT`, 0),
        username: envStr(`ACCOUNT_${index}_PROXY_USERNAME`) ?? '',
        password: envStr(`ACCOUNT_${index}_PROXY_PASSWORD`) ?? ''
    }
}

function buildSaveFingerprint(index: string): ConfigSaveFingerprint {
    return {
        mobile: envBool(`ACCOUNT_${index}_SAVE_FINGERPRINT_MOBILE`, false),
        desktop: envBool(`ACCOUNT_${index}_SAVE_FINGERPRINT_DESKTOP`, false)
    }
}

function getAccountIndexes(): string[] {
    return Object.keys(process.env)
        .map(key => /^ACCOUNT_([1-9]\d*)_EMAIL$/.exec(key)?.[1])
        .filter((index): index is string => Boolean(index && envStr(`ACCOUNT_${index}_EMAIL`)))
        .sort((a, b) => Number(a) - Number(b))
}

export function loadAccounts(): Account[] {
    try {
        ensureEnvLoaded()

        const accounts: Account[] = []

        for (const index of getAccountIndexes()) {
            const email = envStr(`ACCOUNT_${index}_EMAIL`)
            if (!email) continue

            const password = envStr(`ACCOUNT_${index}_PASSWORD`) ?? ''

            accounts.push({
                email,
                password,
                totpSecret: envStr(`ACCOUNT_${index}_TOTP_SECRET`),
                recoveryEmail: envStr(`ACCOUNT_${index}_RECOVERY_EMAIL`) ?? '',
                geoLocale: envStr(`ACCOUNT_${index}_GEO_LOCALE`) ?? 'auto',
                langCode: envStr(`ACCOUNT_${index}_LANG_CODE`) ?? 'en',
                proxy: buildProxy(index),
                saveFingerprint: buildSaveFingerprint(index)
            })
        }

        if (!accounts.length) {
            throw new Error('No accounts found in environment. Set at least one ACCOUNT_N_EMAIL (see env.example).')
        }

        return validateAccounts(accounts)
    } catch (error) {
        if (error instanceof Error) throw error
        throw new Error(String(error))
    }
}

export function loadConfig(): Config {
    try {
        if (configCache) {
            return configCache
        }

        // Check root -> dist -> src (not in dist, but root)
        const configPath = resolveProjectFile('config.json')
        if (!configPath) {
            throw new Error(
                'config.json not found - place it in the project root (dist/ and src/ are also searched as fallbacks)'
            )
        }
        const config = fs.readFileSync(configPath, 'utf-8')

        const unverifiedConfig = JSON.parse(config)
        const configData = validateConfig(unverifiedConfig)

        configCache = configData

        return configData
    } catch (error) {
        if (error instanceof Error) throw error
        throw new Error(String(error))
    }
}
