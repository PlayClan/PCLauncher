/**
 * Finds and deletes the game files that no version needs. It only looks where the launcher downloads to by itself,
 * so a file deleted by mistake comes back at the next start. Worlds, settings and added mods are kept elsewhere.
 */
const fs = require('fs-extra')
const path = require('path')
const { HeliosServer } = require('helios-core/common')

const InstallerLoader = require('./installerloader')
const { usesInstaller } = require('./customversions')

// Versions go first: the mark that a loader is installed must not outlive its files.
const FOLDERS = ['versions', 'libraries', 'mods', 'modstore', 'assets/objects', 'assets/indexes', 'assets/log_configs']

/** Null when the file was never downloaded. One that cannot be read stops the search, its version may need anything. */
const readJson = file => fs.readJson(file).catch(err => {
    if(err.code === 'ENOENT') return null
    throw err
})

// Two spellings of a name are one file on Windows and macOS.
const key = file => path.normalize(file).toLowerCase()

/** The folders, and the assets, that the versions need. */
async function needed({ commonDir, instancesDir, servers }){
    const keep = new Set()
    const add = (...parts) => keep.add(key(path.join(commonDir, ...parts)))
    const addLibrary = file => file && add('libraries', path.dirname(file))
    const addModule = mdl => {
        keep.add(key(path.dirname(mdl.getPath())))
        mdl.subModules.forEach(addModule)
    }
    for(const { rawServer } of servers){
        const { id, minecraftVersion, custom, loader, loaderVersion } = rawServer
        // Read anew, since an offline start takes a mod out of the list in memory.
        new HeliosServer(rawServer, commonDir, instancesDir).modules.forEach(addModule)

        add('versions', minecraftVersion)
        const version = await readJson(path.join(commonDir, 'versions', minecraftVersion, `${minecraftVersion}.json`))
        if(version){
            for(const { downloads } of version.libraries){
                for(const file of [downloads?.artifact, ...Object.values(downloads?.classifiers ?? {})]) addLibrary(file?.path)
            }
            if(version.logging?.client) add('assets', 'log_configs', version.logging.client.file.id)
            const index = path.join('assets', 'indexes', `${version.assetIndex.id}.json`)
            add(index)
            const assets = await readJson(path.join(commonDir, index))
            for(const { hash } of Object.values(assets?.objects ?? {})) add('assets', 'objects', hash.slice(0, 2), hash)
        }

        const fabric = await readJson(path.join(instancesDir, id, 'fabric-loader.json'))
        fabric?.libraries.forEach(library => addLibrary(library.path))
        if(custom && usesInstaller(loader)){
            for(const dir of await InstallerLoader.foldersOf(commonDir, loader, minecraftVersion, loaderVersion)) keep.add(key(dir))
        }
    }
    return keep
}

/**
 * @param {Object} options
 * @param {string} options.commonDir The folder the versions share.
 * @param {string} options.instancesDir The folder with a folder for each version.
 * @param {HeliosServer[]} options.servers Every version there is.
 * @returns {Promise<{file: string, size: number}[]>} The files none of them needs.
 */
exports.find = async function({ commonDir, instancesDir, servers }){
    // Without the official list, everything it names would look unneeded.
    if(!servers.some(serv => !serv.rawServer.custom)) throw Object.assign(new Error('The official versions are not known.'), { code: 'noVersions' })
    const keep = await needed({ commonDir, instancesDir, servers })
    const found = []
    const search = async dir => {
        for(const entry of await fs.readdir(dir, { withFileTypes: true })){
            const file = path.join(dir, entry.name)
            if(keep.has(key(file))) continue
            // A link is neither, what it leads to is not the launcher's.
            if(entry.isDirectory()) await search(file)
            else if(entry.isFile()) found.push({ file, size: (await fs.stat(file)).size })
        }
    }
    for(const folder of FOLDERS){
        const dir = path.join(commonDir, folder)
        if(!await fs.pathExists(dir)) continue
        // Some players link these folders to the ones of another launcher.
        if(path.relative(await fs.realpath(commonDir), await fs.realpath(dir)) !== path.normalize(folder)) continue
        if(!keep.has(key(dir))) await search(dir)
    }
    return found
}

/**
 * Deletes what find returned, and the folders that are empty after it.
 *
 * @returns {Promise<{freed: number, failed: number}>} The bytes deleted, and how many files could not be.
 */
exports.remove = async function(commonDir, files){
    const tops = FOLDERS.map(folder => path.join(commonDir, folder))
    let freed = 0
    let failed = 0
    for(const { file, size } of files){
        try {
            await fs.unlink(file)
            freed += size
        } catch(err) {
            console.warn('Could not delete an unneeded file', err)
            failed++
            continue
        }
        for(let dir = path.dirname(file); !tops.includes(dir); dir = path.dirname(dir)){
            // Only an empty folder can be deleted this way.
            if(!await fs.promises.rmdir(dir).then(() => true, () => false)) break
        }
    }
    return { freed, failed }
}
