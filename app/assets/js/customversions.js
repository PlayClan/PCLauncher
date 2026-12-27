/**
 * Versions the player makes, beside the ones the distribution lists. Plain data and no Electron,
 * so scripts/check-custom.js can run it.
 */
const crypto = require('crypto')
const path = require('path')
const { mcVersionAtLeast } = require('helios-core/common')

const PREFIX = 'custom-'
// The id names the game folder, so nothing in it may leave the instances folder.
const ID = /^custom-[a-z0-9.-]+$/
const RELEASE = /^\d+\.\d+(\.\d+)?$/
// Older releases lay their assets out in a way the launcher does not build.
const OLDEST = '1.7.10'
// Mojang ships no Apple Silicon libraries before this one.
const OLDEST_APPLE_SILICON = '1.19'
// Releases from here on carry a logging library without the Log4Shell hole.
const PATCHED_LOG4J = '1.18.1'

exports.isCustomId = id => String(id).startsWith(PREFIX)

// Names are shown through innerHTML, in a window that has Node.
exports.cleanName = name => String(name ?? '').replace(/[<>&"'`\p{Cc}]/gu, '').trim().slice(0, 40)

/** config.json can be edited by hand, so a record is checked before it names a folder. */
exports.isValid = record => ID.test(record?.id) && RELEASE.test(record.minecraft)
    && record.loader?.type === 'vanilla' && Number.isInteger(record.java)

exports.playableReleases = function(manifest, platform = process.platform, arch = process.arch){
    const oldest = platform === 'darwin' && arch === 'arm64' ? OLDEST_APPLE_SILICON : OLDEST
    return manifest.versions
        .filter(v => v.type === 'release' && RELEASE.test(v.id) && mcVersionAtLeast(oldest, v.id))
        .map(v => v.id)
}

exports.javaMajor = function(versionJson){
    const major = versionJson.javaVersion?.majorVersion ?? 8
    // Java 16 is no longer offered, and 17 runs what asked for it.
    return major === 16 ? 17 : major
}

exports.newRecord = (minecraft, name, java) => ({
    id: `${PREFIX}${minecraft}-${crypto.randomBytes(3).toString('hex')}`,
    name: exports.cleanName(name) || minecraft,
    minecraft,
    loader: { type: 'vanilla' },
    java
})

/**
 * The shape the distribution gives a server, so the rest of the launcher reads both alike.
 *
 * @param {Object} record A valid custom version record.
 * @param {Object} [discord] The main server's Discord settings.
 */
exports.toRawServer = function(record, discord){
    const name = exports.cleanName(record.name) || record.minecraft
    return {
        id: record.id,
        name,
        version: '',
        minecraftVersion: record.minecraft,
        description: `Vanilla ${record.minecraft}`,
        icon: 'assets/images/SealCircle.png',
        mainServer: false,
        autoconnect: false,
        // The server object parses an address. Nothing joins this one.
        address: 'localhost',
        modules: [],
        custom: true,
        loader: record.loader.type,
        javaOptions: { supported: record.java === 8 ? '8.x' : `>=${record.java}.x`, suggestedMajor: record.java },
        ...(discord && { discord: { ...discord, shortId: name } })
    }
}

/** A mod loader's version file for the game without one. It adds nothing to Mojang's. */
exports.vanillaLoader = versionJson => ({
    id: versionJson.id,
    mainClass: versionJson.mainClass,
    arguments: { jvm: [], game: [] },
    minecraftArguments: versionJson.minecraftArguments
})

/** The JVM argument that loads Mojang's safe log settings, or null where the game needs none. */
exports.logArgument = function(versionJson, commonDir){
    const file = versionJson.logging?.client?.file
    if(!file || mcVersionAtLeast(PATCHED_LOG4J, versionJson.id)) return null
    return `-Dlog4j.configurationFile=${path.join(commonDir, 'assets', 'log_configs', path.basename(file.id))}`
}
