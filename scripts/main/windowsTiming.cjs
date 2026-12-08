'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { writeJsonAtomic } = require('../atomicFile.cjs')

function migrateWindowsTiming(dataDir) {
    const marker = path.join(dataDir, 'config', 'windows-timing-20261207.json')
    if (fs.existsSync(marker)) return { applied: false }

    const configPath = path.join(dataDir, 'config.json')
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    const updated = {
        ...config,
        clusters: 1,
        accountDelay: { ...config.accountDelay, min: '1min', max: '3min' },
        searchSettings: {
            ...config.searchSettings,
            parallelSearching: false,
            searchDelay: { ...config.searchSettings?.searchDelay, min: '15sec', max: '35sec' },
            readDelay: { ...config.searchSettings?.readDelay, min: '30sec', max: '75sec' }
        }
    }
    const { ConfigSchema } = require('../../dist/util/Validator.js')
    const validation = ConfigSchema.safeParse(updated)
    if (!validation.success) {
        throw new Error(
            `Invalid config fields: ${validation.error.issues.map(issue => issue.path.join('.')).join(', ')}`
        )
    }

    writeJsonAtomic(configPath, updated)
    fs.mkdirSync(path.dirname(marker), { recursive: true })
    writeJsonAtomic(marker, { profile: 'linux-timing-20261207' }, { backup: false })
    return { applied: true }
}

if (require.main === module) {
    try {
        if (!process.argv[2]) throw new Error('Windows data directory is required')
        console.log(JSON.stringify(migrateWindowsTiming(process.argv[2])))
    } catch (error) {
        console.error(`Windows timing update failed: ${error.message}`)
        process.exitCode = 1
    }
}

module.exports = { migrateWindowsTiming }
