/**
 * Versions the player makes, beside the ones the distribution lists. Plain data and no Electron,
 * so scripts/check-custom.js can run it.
 */
const crypto = require('crypto')
const path = require('path')
const { mcVersionAtLeast } = require('helios-core/common')
const { Type } = require('helios-distribution-types')

const PREFIX = 'custom-'
// The id names the game folder, so nothing in it may leave the instances folder.
const ID = /^custom-[a-z0-9.-]+$/
const RELEASE = /^\d+\.\d+(\.\d+)?$/
const LOADER_VERSION = /^[\w.+-]+$/
const LOADERS = { vanilla: 'Vanilla', fabric: 'Fabric', quilt: 'Quilt', neoforge: 'NeoForge', forge: 'Forge' }
// Older releases lay their assets out in a way the launcher does not build.
const OLDEST = '1.7.10'
// Mojang ships no Apple Silicon libraries before this one.
const OLDEST_APPLE_SILICON = '1.19'
// Releases from here on carry a logging library without the Log4Shell hole.
const PATCHED_LOG4J = '1.18.1'

exports.LOADERS = LOADERS

exports.isCustomId = id => String(id).startsWith(PREFIX)

/** The mod loader of a version, whether the distribution lists it or the player made it. */
exports.loaderOf = serv => serv.rawServer.loader ?? (serv.modules.some(mdl => mdl.rawModule.type === Type.Fabric) ? 'fabric' : 'forge')

/** The loaders whose Modrinth files run under this one. */
exports.modLoaders = loader => loader === 'quilt' ? ['quilt', 'fabric'] : [loader]

/** Quilt loads Fabric mods. */
exports.usesFabricMods = serv => ['fabric', 'quilt'].includes(exports.loaderOf(serv))

/** Iris keeps its shader choice in the same place under all of these. */
exports.usesIris = serv => ['fabric', 'quilt', 'neoforge'].includes(exports.loaderOf(serv))

/** Loaders that come as an installer, which writes its own version file. */
exports.usesInstaller = loader => ['neoforge', 'forge'].includes(loader)

exports.defaultName = (minecraft, loader) => loader === 'vanilla' ? minecraft : `${minecraft} ${LOADERS[loader]}`

// Names are shown through innerHTML, in a window that has Node.
exports.cleanName = name => String(name ?? '').replace(/[<>&"'`\p{Cc}]/gu, '').trim().slice(0, 40)

/** config.json can be edited by hand, so a record is checked before it names a folder. */
exports.isValid = record => ID.test(record?.id) && RELEASE.test(record.minecraft) && Number.isInteger(record.java)
    && Object.hasOwn(LOADERS, record.loader?.type)
    && (record.loader.type === 'vanilla' || LOADER_VERSION.test(record.loader.version ?? ''))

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

exports.newRecord = (minecraft, name, java, loader = { type: 'vanilla' }) => ({
    id: `${PREFIX}${minecraft}-${crypto.randomBytes(3).toString('hex')}`,
    name: exports.cleanName(name) || exports.defaultName(minecraft, loader.type),
    minecraft,
    loader,
    java
})

/**
 * The shape the distribution gives a server, so the rest of the launcher reads both alike.
 *
 * @param {Object} record A valid custom version record.
 * @param {Object} [discord] The main server's Discord settings.
 */
exports.toRawServer = function(record, discord){
    const { type, version } = record.loader
    const name = exports.cleanName(record.name) || exports.defaultName(record.minecraft, type)
    // Forge and NeoForge releases are made for the Java Mojang ships with the game, not whichever is newest.
    const exactJava = record.java === 8 || exports.usesInstaller(type)
    return {
        id: record.id,
        name,
        version: '',
        minecraftVersion: record.minecraft,
        description: `${LOADERS[type]} ${version ?? record.minecraft}`,
        icon: 'assets/images/SealCircle.png',
        mainServer: false,
        autoconnect: false,
        // The server object parses an address. Nothing joins this one.
        address: 'localhost',
        modules: [],
        custom: true,
        loader: type,
        loaderVersion: version,
        javaOptions: { supported: exactJava ? `${record.java}.x` : `>=${record.java}.x`, suggestedMajor: record.java },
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
