// Reads Modrinth's modpack files (.mrpack) and changes nothing. A pack can come from anyone, so all
// of it is checked here and what this returns is safe to install. Its texts must not go into HTML.
// https://support.modrinth.com/en/articles/8802351-modrinth-modpack-format-mrpack
const StreamZip = require('node-stream-zip')

const CustomVersions = require('./customversions')
const { neoForgePrefix } = require('./installerloader')

const INDEX = 'modrinth.index.json'
const INDEX_LIMIT = 16 * 1024 * 1024
// Later ones replace files of earlier ones.
const OVERRIDES = ['overrides/', 'client-overrides/']
// The places Modrinth lets a pack download from.
const MODRINTH = 'cdn.modrinth.com'
const HOSTS = [MODRINTH, 'github.com', 'raw.githubusercontent.com', 'gitlab.com']
const LOADER_IDS = { 'fabric-loader': 'fabric', 'quilt-loader': 'quilt', neoforge: 'neoforge', forge: 'forge' }

// The launcher keeps its own notes in these and trusts them, so they never come from a pack.
const OWN = /^(fabric-loader|modrinth|modpack)\.json$/i

const fault = (code, detail, cause) => Object.assign(new Error(`${code}${detail ? `: ${detail}` : ''}`, { cause }), { code, detail })

/** A path that stays in the game folder on every system. Windows also takes "\" and "C:", and drops dots and spaces at the end. */
function safePath(value){
    if(typeof value !== 'string' || /[\\:\p{Cc}]/u.test(value) || value.split('/').some(part => /^[. ]*$/.test(part))){
        throw fault('unsafePath', String(value))
    }
    return value
}

function allowedUrls(downloads, file){
    const urls = downloads.filter(url => {
        const { protocol, host } = URL.parse(url) ?? {}
        return protocol === 'https:' && HOSTS.includes(host)
    })
    if(urls.length === 0) throw fault('badSource', file)
    return urls
}

function parseFile({ path, hashes, env, downloads, fileSize }){
    const target = safePath(path)
    if(!/^[0-9a-f]{128}$/i.test(hashes.sha512)) throw fault('notPack', `no SHA-512 for ${target}`)
    return {
        path: target,
        urls: allowedUrls(downloads, target),
        sha512: hashes.sha512.toLowerCase(),
        // Only for the progress bar.
        size: Number.isSafeInteger(fileSize) && fileSize > 0 ? fileSize : 0,
        optional: env?.client === 'optional'
    }
}

/** The Minecraft version and loader. Anything else a pack asks for would be missing in the game, so it is refused. */
function parseDependencies({ minecraft, ...others }){
    const ids = Object.keys(others)
    const unknown = ids.find(id => !Object.hasOwn(LOADER_IDS, id))
    if(unknown || ids.length > 1) throw fault('unsupported', unknown ?? ids.join(', '))
    // The patterns below would take a list with one text in it for that text.
    if([minecraft, ...Object.values(others)].some(value => typeof value !== 'string')) throw fault('unsupported', 'minecraft')
    const loader = ids.length ? { type: LOADER_IDS[ids[0]], version: others[ids[0]] } : { type: 'vanilla' }
    // NeoForge for 1.20.1 was still a copy of Forge, with other numbers and from another place.
    const foreign = loader.type === 'neoforge' && !loader.version.startsWith(neoForgePrefix(minecraft))
    if(foreign || !CustomVersions.isValid(CustomVersions.newRecord(minecraft, '', 8, loader))){
        throw fault('unsupported', [minecraft, loader.type, loader.version].filter(Boolean).join(' '))
    }
    return { minecraft, loader }
}

function parseIndex(index){
    if(index.formatVersion !== 1 || index.game !== 'minecraft') throw fault('unsupported', `${index.game} ${index.formatVersion}`)
    const files = index.files.filter(file => file.env?.client !== 'unsupported').map(parseFile).filter(file => !OWN.test(file.path))
    return {
        name: CustomVersions.cleanName(index.name),
        version: CustomVersions.cleanName(index.versionId),
        ...parseDependencies(index.dependencies),
        // On a Mac and on Windows two names that differ only in case are one file.
        files: [...new Map(files.map(file => [file.path.toLowerCase(), file])).values()]
    }
}

async function readIndex(zip){
    const chunks = []
    let size = 0
    // The zip library trusts the size that some entries state, so it is counted here.
    for await (const chunk of await zip.stream(INDEX)){
        size += chunk.length
        if(size > INDEX_LIMIT) throw fault('notPack', 'the index is too large')
        chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks))
}

function listOverrides(entries){
    const found = new Map()
    for(const folder of OVERRIDES){
        for(const { name, size, isDirectory } of entries){
            if(isDirectory || !name.startsWith(folder)) continue
            const path = safePath(name.slice(folder.length))
            if(!OWN.test(path)) found.set(path, { path, entry: name, size })
        }
    }
    return [...found.values()]
}

/**
 * @param {string} file The .mrpack file.
 * @returns {Promise<{name: string, version: string, minecraft: string, loader: {type: string, version?: string},
 *   files: {path: string, urls: string[], sha512: string, size: number, optional: boolean}[],
 *   overrides: {path: string, entry: string, size: number}[]}>} files are to be downloaded. overrides are
 *   entries of the zip and go over them.
 * @throws {Error} With a code: notPack, unsafePath, badSource or unsupported. detail says what it is about.
 */
async function read(file){
    // Names are checked by safePath, and only those that would be used.
    const zip = new StreamZip.async({ file, skipEntryNameValidation: true })
    try {
        return { ...parseIndex(await readIndex(zip)), overrides: listOverrides(Object.values(await zip.entries())) }
    } catch(err) {
        // Whatever else goes wrong, the file is damaged or has another shape.
        throw ['notPack', 'unsafePath', 'badSource', 'unsupported'].includes(err.code) ? err : fault('notPack', err.message, err)
    } finally {
        await zip.close().catch(() => {})
    }
}

/** How many mods Modrinth never had a look at, because they come inside the pack or from elsewhere. */
const unchecked = pack => pack.overrides.filter(({ path }) => /\.jar(\.disabled)?$|^mods\/.*\.(zip|litemod)$/i.test(path)).length
    + pack.files.filter(({ urls }) => urls.some(url => new URL(url).host !== MODRINTH)).length

/** Whether installing the pack downloads from Modrinth. */
const usesModrinth = pack => pack.files.some(({ urls }) => urls.some(url => new URL(url).host === MODRINTH))

module.exports = { INDEX, LOADER_IDS, OWN, parseDependencies, read, unchecked, usesModrinth, safePath }
