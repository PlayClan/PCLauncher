// Writes one of the player's versions as a Modrinth modpack (.mrpack), for mrpack.js and other launchers to read.
const crypto = require('crypto')
const fs = require('fs-extra')
const path = require('path')
const AdmZip = require('adm-zip')

const CustomVersions = require('./customversions')
const { INDEX, LOADER_IDS, OWN, read, safePath } = require('./mrpack')
const { readManifest } = require('./packinstall')
const { projectOfUrl } = require('./modrinth')

const OPTIONS = 'options.txt'
const FOLDERS = ['mods', 'resourcepacks', 'shaderpacks', 'config']
// Whatever a modpack brought, these are about the player by now.
const PRIVATE = /^((saves|screenshots|logs|crash-reports|backups)\/|servers\.dat|options\.txt$)/i
const ON_MODRINTH = /^(mods|resourcepacks|shaderpacks)\/.*\.(jar|zip)(\.disabled)?$/i
const MOD_OFF = /^(mods\/[^/]+\.jar)\.disabled$/i
// shortcut: the zip is built in memory, write it as a stream if players have more than this outside Modrinth.
const INSIDE_LIMIT = 512 * 1024 * 1024

/** The files below a folder, with "/" in their paths. Hidden ones and links stay out, a link can lead anywhere. */
async function walk(dir, folder){
    const entries = await fs.readdir(path.join(dir, folder), { withFileTypes: true }).catch(err => {
        if(err.code === 'ENOENT') return []
        throw err
    })
    const found = await Promise.all(entries.filter(entry => !entry.name.startsWith('.')).map(entry => {
        const name = `${folder}/${entry.name}`
        return entry.isDirectory() ? walk(dir, name) : entry.isFile() ? [name] : []
    }))
    return found.flat()
}

const isSafe = name => {
    try {
        return Boolean(safePath(name))
    } catch(_) {
        return false
    }
}

async function hashesOf(file){
    const sha1 = crypto.createHash('sha1'), sha512 = crypto.createHash('sha512')
    for await (const chunk of fs.createReadStream(file)){
        sha1.update(chunk)
        sha512.update(chunk)
    }
    return { sha1: sha1.digest('hex'), sha512: sha512.digest('hex') }
}

/** What a friend needs of a game folder. */
async function listFiles(dir, settings){
    const fromPack = [...(await readManifest(dir)).values()].map(entry => entry.path).filter(name => !PRIVATE.test(name) && !OWN.test(name))
    const names = new Set((await Promise.all(FOLDERS.map(folder => walk(dir, folder)))).flat())
    for(const name of [...fromPack, ...(settings ? [OPTIONS] : [])]){
        const stat = await fs.lstat(path.join(dir, name)).catch(() => null)
        if(stat?.isFile()) names.add(name)
    }
    const lower = new Set([...names].map(name => name.toLowerCase()))
    // Of a mod that is there twice, only the one in use.
    return [...names].filter(name => !MOD_OFF.test(name) || !lower.has(name.toLowerCase().replace(MOD_OFF, '$1')))
}

/**
 * @param {Object} options
 * @param {string} options.dir The game folder.
 * @param {string} options.name
 * @param {string} options.version What the pack calls this state of it.
 * @param {string} options.minecraft
 * @param {{type: string, version?: string}} options.loader
 * @param {boolean} options.settings Whether the game's own options go along.
 * @param {(sha1s: string[]) => Promise<Object>} options.lookup The Modrinth version of each file it knows, by SHA-1.
 * @param {string} options.to The file to write.
 * @returns {Promise<{linked: number, inside: number, skipped: string[], size: number}>} How many mods and packs are links
 *   and how many are in the file, what no other system could store, and the size of the file.
 * @throws {Error} With code tooLarge, or whatever lookup and the disk say.
 */
async function write({ dir, name, version, minecraft, loader, settings, lookup, to }){
    const all = await listFiles(dir, settings)
    const names = all.filter(isSafe).sort()
    const hashes = new Map()
    for(const file of names.filter(file => ON_MODRINTH.test(file))) hashes.set(file, await hashesOf(path.join(dir, file)))
    const known = await lookup([...new Set([...hashes.values()].map(({ sha1 }) => sha1))])

    const files = []
    const inside = []
    let insideSize = 0
    for(const file of names){
        const own = hashes.get(file)
        const there = own && known[own.sha1]?.files.find(other => other.hashes.sha512 === own.sha512 && projectOfUrl(other.url))
        const { size } = await fs.stat(path.join(dir, file))
        if(there){
            const off = MOD_OFF.test(file)
            files.push({
                path: file.replace(MOD_OFF, '$1'),
                hashes: own,
                // An optional mod is installed switched off.
                env: { client: off ? 'optional' : 'required', server: 'optional' },
                downloads: [there.url],
                fileSize: size
            })
        } else {
            inside.push(file)
            insideSize += size
        }
    }
    if(insideSize > INSIDE_LIMIT) throw Object.assign(new Error('Too much is not on Modrinth.'), { code: 'tooLarge' })

    const loaderId = Object.keys(LOADER_IDS).find(id => LOADER_IDS[id] === loader.type)
    const zip = new AdmZip()
    zip.addFile(INDEX, Buffer.from(JSON.stringify({
        formatVersion: 1,
        game: 'minecraft',
        versionId: version,
        name: CustomVersions.cleanName(name),
        files,
        // Old Forge builds end in the Minecraft version, which packs leave out.
        dependencies: { minecraft, ...(loaderId && { [loaderId]: loader.version.replace(`-${minecraft}`, '') }) }
    }, null, 2)))
    for(const file of inside){
        const data = await fs.readFile(path.join(dir, file))
        // The last server the player joined is theirs to tell.
        zip.addFile(`overrides/${file}`, file === OPTIONS ? Buffer.from(data.toString('utf8').replace(/^lastServer:.*(\r?\n|$)/m, '')) : data)
    }

    const partial = `${to}.partial`
    try {
        await fs.writeFile(partial, await zip.toBufferPromise())
        // What a friend's launcher would refuse must not be handed out.
        const pack = await read(partial)
        if(pack.files.length !== files.length || pack.overrides.length !== inside.length) throw new Error('The file does not hold everything.')
        await fs.move(partial, to, { overwrite: true })
    } finally {
        await fs.remove(partial)
    }
    return {
        linked: files.length,
        inside: inside.filter(file => hashes.has(file)).length,
        skipped: all.filter(file => !isSafe(file)),
        size: (await fs.stat(to)).size
    }
}

module.exports = { write }
