const fs        = require('fs-extra')
const path      = require('path')
const StreamZip = require('node-stream-zip')
const { ipcRenderer, shell, webUtils } = require('electron')
const { SHELL_OPCODE } = require('./ipcconstants')

// Group #1: File Name (without .disabled, if any)
// Group #2: File Extension (jar, zip, or litemod)
// Group #3: If it is disabled (if string 'disabled' is present)
const MOD_REGEX = /^(.+(jar|zip|litemod))(?:\.(disabled))?$/
const DISABLED_EXT = '.disabled'

const ZIP_REGEX = /^(.+)\.zip$/
const SHADER_OPTION = /shaderPack=(.+)/
const SHADER_TOGGLE = /enableShaders=(.+)/
const SHADER_DIR = 'shaderpacks'
const RESOURCEPACK_DIR = 'resourcepacks'
const GAME_OPTIONS = 'options.txt'
const SAVES_DIR = 'saves'
const BACKUP_DIR = 'backups'
// Only folders named like this are ours to delete, Minecraft and the player also use the backups folder.
const UNFINISHED_BACKUP = /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.partial$/
// Larger than any real pack icon or metadata file.
const PACK_FILE_LIMIT = 4 * 1024 * 1024
const SHADER_CONFIG_FORGE = 'oculus.properties'
const SHADER_CONFIG_FABRIC = 'iris.properties'

/**
 * Validate that the given directory exists. If not, it is
 * created.
 * 
 * @param {string} modsDir The path to the mods directory.
 */
exports.validateDir = function(dir) {
    fs.ensureDirSync(dir)
}

/**
 * Scan for drop-in mods in both the mods folder and version
 * safe mods folder.
 * 
 * @param {string} modsDir The path to the mods directory.
 * @param {string} version The minecraft version of the server configuration.
 * 
 * @returns {{fullName: string, name: string, ext: string, disabled: boolean}[]}
 * An array of objects storing metadata about each discovered mod.
 */
exports.scanForDropinMods = function(modsDir, version) {
    const modsDiscovered = []
    if(fs.existsSync(modsDir)){
        let modCandidates = fs.readdirSync(modsDir)
        let verCandidates = []
        const versionDir = path.join(modsDir, version)
        if(fs.existsSync(versionDir)){
            verCandidates = fs.readdirSync(versionDir)
        }
        for(let file of modCandidates){
            const match = MOD_REGEX.exec(file)
            if(match != null){
                modsDiscovered.push({
                    fullName: match[0],
                    name: match[1],
                    ext: match[2],
                    disabled: match[3] != null
                })
            }
        }
        for(let file of verCandidates){
            const match = MOD_REGEX.exec(file)
            if(match != null){
                modsDiscovered.push({
                    fullName: path.join(version, match[0]),
                    name: match[1],
                    ext: match[2],
                    disabled: match[3] != null
                })
            }
        }
    }
    return modsDiscovered
}

/**
 * Add dropin mods.
 * 
 * @param {FileList} files The files to add.
 * @param {string} modsDir The path to the mods directory.
 */
exports.addDropinMods = function(files, modsdir) {

    exports.validateDir(modsdir)

    for(let f of files) {
        if(MOD_REGEX.exec(f.name) != null) {
            fs.moveSync(webUtils.getPathForFile(f), path.join(modsdir, f.name))
        }
    }

}

/**
 * Delete a drop-in mod from the file system.
 * 
 * @param {string} modsDir The path to the mods directory.
 * @param {string} fullName The fullName of the discovered mod to delete.
 * 
 * @returns {Promise.<boolean>} True if the mod was deleted, otherwise false.
 */
exports.deleteDropinMod = async function(modsDir, fullName){

    const res = await ipcRenderer.invoke(SHELL_OPCODE.TRASH_ITEM, path.join(modsDir, fullName))

    if(!res.result) {
        shell.beep()
        console.error('Error deleting drop-in mod.', res.error)
        return false
    }

    return true
}

/**
 * Toggle a discovered mod on or off. This is achieved by either 
 * adding or disabling the .disabled extension to the local file.
 * 
 * @param {string} modsDir The path to the mods directory.
 * @param {string} fullName The fullName of the discovered mod to toggle.
 * @param {boolean} enable Whether to toggle on or off the mod.
 * 
 * @returns {Promise.<void>} A promise which resolves when the mod has
 * been toggled. If an IO error occurs the promise will be rejected.
 */
exports.toggleDropinMod = function(modsDir, fullName, enable){
    return new Promise((resolve, reject) => {
        const oldPath = path.join(modsDir, fullName)
        const newPath = path.join(modsDir, enable ? fullName.substring(0, fullName.indexOf(DISABLED_EXT)) : fullName + DISABLED_EXT)

        fs.rename(oldPath, newPath, (err) => {
            if(err){
                reject(err)
            } else {
                resolve()
            }
        })
    })
}

/**
 * Check if a drop-in mod is enabled.
 * 
 * @param {string} fullName The fullName of the discovered mod to toggle.
 * @returns {boolean} True if the mod is enabled, otherwise false.
 */
exports.isDropinModEnabled = function(fullName){
    return !fullName.endsWith(DISABLED_EXT)
}

/**
 * Scan for shaderpacks inside the shaderpacks folder.
 * 
 * @param {string} instanceDir The path to the server instance directory.
 * 
 * @returns {{fullName: string, name: string}[]}
 * An array of objects storing metadata about each discovered shaderpack.
 */
exports.scanForShaderpacks = function(instanceDir){
    const shaderDir = path.join(instanceDir, SHADER_DIR)
    const packsDiscovered = [{
        fullName: 'OFF',
        name: Lang.queryJS('dropinmodutil.off')
    }]
    if(fs.existsSync(shaderDir)){
        let modCandidates = fs.readdirSync(shaderDir)
        for(let file of modCandidates){
            const match = ZIP_REGEX.exec(file)
            if(match != null){
                packsDiscovered.push({
                    fullName: match[0],
                    name: match[1]
                })
            }
        }
    }
    return packsDiscovered
}

/**
 * Read the optionsshaders.txt file to locate the current
 * enabled pack. If the file does not exist, OFF is returned.
 * 
 * @param {string} instanceDir The path to the server instance directory.
 * 
 * @returns {string} The file name of the enabled shaderpack.
 */
exports.getEnabledShaderpack = function(instanceDir, usingFabricLoader){
    instanceDir = path.join(instanceDir, "config/")
    exports.validateDir(instanceDir)

    let optionsShaders;
    if (usingFabricLoader) {
        optionsShaders = path.join(instanceDir, SHADER_CONFIG_FABRIC)
    } else {
        optionsShaders = path.join(instanceDir, SHADER_CONFIG_FORGE)
    }
    if(fs.existsSync(optionsShaders)){
        const buf = fs.readFileSync(optionsShaders, {encoding: 'utf-8'})
        const match = SHADER_OPTION.exec(buf)
        const enabled = SHADER_TOGGLE.exec(buf)
        // Iris and Oculus treat a missing enableShaders line as true.
        if (enabled?.[1] == "false") {
            return 'OFF'
        } else {
            if(match != null){
                return match[1]
            } else {
                console.warn('WARNING: Shaderpack regex failed.')
            }
        }
    }
    return 'OFF'
}

/**
 * Set the enabled shaderpack.
 * 
 * @param {string} instanceDir The path to the server instance directory.
 * @param {string} pack the file name of the shaderpack.
 */
exports.setEnabledShaderpack = function(instanceDir, pack, usingFabricLoader){
    instanceDir = path.join(instanceDir, "config/")
    exports.validateDir(instanceDir)

    let optionsShaders;
    if (usingFabricLoader) {
        optionsShaders = path.join(instanceDir, SHADER_CONFIG_FABRIC)
    } else {
        optionsShaders = path.join(instanceDir, SHADER_CONFIG_FORGE)
    }
    let buf
    if(fs.existsSync(optionsShaders)){
        buf = fs.readFileSync(optionsShaders, {encoding: 'utf-8'})
        const set = (regex, line) => buf = regex.test(buf) ? buf.replace(regex, line) : `${buf}\n${line}`
        set(SHADER_OPTION, `shaderPack=${pack}`)
        set(SHADER_TOGGLE, `enableShaders=${pack == 'OFF' ? 'false' : 'true'}`)
    } else {
        buf = `shaderPack=${pack}\nenableShaders=${pack == 'OFF' ? 'false' : 'true'}`
    }
    fs.writeFileSync(optionsShaders, buf, {encoding: 'utf-8'})
}

/**
 * Move dropped .zip packs into a folder. A pack whose name is already there stays where it is.
 * 
 * @param {FileList} files The files to add.
 * @param {string} dir The pack folder.
 */
function addPacks(files, dir) {
    exports.validateDir(dir)

    for(let f of files) {
        const target = path.join(dir, f.name)
        if(ZIP_REGEX.test(f.name) && !fs.existsSync(target)) {
            fs.moveSync(webUtils.getPathForFile(f), target)
        }
    }
}

/**
 * Add shaderpacks.
 * 
 * @param {FileList} files The files to add.
 * @param {string} instanceDir The path to the server instance directory.
 */
exports.addShaderpacks = function(files, instanceDir) {
    addPacks(files, path.join(instanceDir, SHADER_DIR))
}

/**
 * Add resource packs.
 * 
 * @param {FileList} files The files to add.
 * @param {string} instanceDir The path to the server instance directory.
 */
exports.addResourcepacks = function(files, instanceDir) {
    addPacks(files, path.join(instanceDir, RESOURCEPACK_DIR))
}

/**
 * List the installed resource packs, both .zip files and unpacked folders.
 * 
 * @param {string} instanceDir The path to the server instance directory.
 * @returns {string[]} Their file names.
 */
exports.scanForResourcepacks = function(instanceDir) {
    const dir = path.join(instanceDir, RESOURCEPACK_DIR)
    if(!fs.existsSync(dir)) return []
    return fs.readdirSync(dir).filter(name => ZIP_REGEX.test(name) || fs.existsSync(path.join(dir, name, 'pack.mcmeta')))
}

function packDescription(meta) {
    const text = c => typeof c === 'string' ? c : Array.isArray(c) ? c.map(text).join('') : c == null ? '' : (c.text ?? '') + text(c.extra)
    try {
        const { description } = JSON.parse(meta.toString('utf8').replace(/^\uFEFF/, '')).pack
        // The section sign starts a Minecraft colour code.
        return text(description).replace(/\u00a7./g, '').trim()
    } catch(err) {
        return ''
    }
}

/**
 * Read a resource pack's icon and description without loading the whole pack.
 * 
 * @param {string} instanceDir The path to the server instance directory.
 * @param {string} name A file name from scanForResourcepacks.
 * @returns {Promise<{icon: ?string, description: string}>} The icon as a data URL.
 * A pack that cannot be read has neither.
 */
exports.readResourcepack = async function(instanceDir, name) {
    const file = path.join(instanceDir, RESOURCEPACK_DIR, name)
    let zip = null
    const read = async entryName => {
        try {
            if(zip == null) {
                const loose = path.join(file, entryName)
                return (await fs.stat(loose)).size <= PACK_FILE_LIMIT ? await fs.readFile(loose) : null
            }
            const entry = await zip.entry(entryName)
            return entry && entry.size <= PACK_FILE_LIMIT ? await zip.entryData(entry) : null
        } catch(err) {
            return null
        }
    }
    // Names are not validated because nothing is extracted to disk.
    if(!(await fs.stat(file)).isDirectory()) zip = new StreamZip.async({ file, skipEntryNameValidation: true })
    const icon = await read('pack.png')
    const meta = await read('pack.mcmeta')
    await zip?.close().catch(() => {})
    return { icon: icon && `data:image/png;base64,${icon.toString('base64')}`, description: packDescription(meta) }
}

exports.hasGameSettings = function(instanceDir) {
    return fs.existsSync(path.join(instanceDir, GAME_OPTIONS))
}

/**
 * Copy keybinds, game options, added packs and the chosen shader from one version into another.
 * The target keeps a backup of its options and every pack it already has. Running it twice changes nothing.
 * 
 * @param {{dir: string, fabric: boolean, shipped: Set<string>}} from The source version. shipped holds the
 * paths it downloads by itself, such as shaderpacks/X.zip, which are not copied.
 * @param {{dir: string, fabric: boolean}} to The target version.
 * @returns {Promise<number>} How many packs were added.
 */
exports.copyGameSettings = async function(from, to) {
    // Files are built here and then renamed into place, so the game never sees a half-written one.
    const staging = path.join(to.dir, '.copying')
    await fs.remove(staging)
    await fs.ensureDir(staging)

    let added = 0
    for(const dir of [RESOURCEPACK_DIR, SHADER_DIR]){
        const source = path.join(from.dir, dir)
        if(!await fs.pathExists(source)) continue
        for(const name of await fs.readdir(source)){
            const target = path.join(to.dir, dir, name)
            if(name.startsWith('.') || from.shipped.has(`${dir}/${name}`) || await fs.pathExists(target)) continue
            const part = path.join(staging, name)
            await fs.copy(path.join(source, name), part)
            await fs.move(part, target)
            // A .txt next to a shader pack holds that pack's settings, it is not a pack.
            if(!name.endsWith('.txt')) added++
        }
    }

    const options = await fs.readFile(path.join(from.dir, GAME_OPTIONS))
    const target = path.join(to.dir, GAME_OPTIONS)
    const current = await fs.pathExists(target) ? await fs.readFile(target) : null
    if(current == null || !current.equals(options)){
        if(current != null){
            await fs.writeFile(path.join(to.dir, `options-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`), current)
        }
        const part = path.join(staging, GAME_OPTIONS)
        await fs.writeFile(part, options)
        await fs.rename(part, target)
    }

    const shader = exports.getEnabledShaderpack(from.dir, from.fabric)
    if(shader !== 'OFF' && await fs.pathExists(path.join(to.dir, SHADER_DIR, shader))){
        exports.setEnabledShaderpack(to.dir, shader, to.fabric)
    }

    await fs.remove(staging)
    return added
}

/**
 * @param {string} instanceDir The version's game folder.
 * @returns {Promise<number>} How many worlds it has.
 */
exports.countWorlds = async function(instanceDir) {
    const saves = path.join(instanceDir, SAVES_DIR)
    if(!await fs.pathExists(saves)) return 0
    const worlds = await Promise.all((await fs.readdir(saves)).map(name => fs.pathExists(path.join(saves, name, 'level.dat'))))
    return worlds.filter(Boolean).length
}

/**
 * Copy the saves folder into a folder in backups named after the local time. It only gets
 * that name once the copy is complete.
 *
 * @param {string} instanceDir The version's game folder.
 * @returns {Promise<string>} The folder holding the backup.
 */
exports.backupWorlds = async function(instanceDir) {
    const backups = path.join(instanceDir, BACKUP_DIR)
    await fs.ensureDir(backups)
    // Left behind when the launcher was closed in the middle of a copy.
    for(const name of await fs.readdir(backups)){
        if(UNFINISHED_BACKUP.test(name)) await fs.remove(path.join(backups, name))
    }
    // Such as 2026-12-26_11-15-30.
    const target = path.join(backups, new Date().toLocaleString('sv-SE').replace(' ', '_').replace(/:/g, '-'))
    const partial = `${target}.partial`
    try {
        // A linked saves folder or world is followed, so the backup holds the files themselves.
        // FICLONE shares disk space where the file system can, such as APFS, and copies elsewhere.
        await fs.promises.cp(await fs.realpath(path.join(instanceDir, SAVES_DIR)), partial, {
            recursive: true,
            dereference: true,
            preserveTimestamps: true,
            mode: fs.constants.COPYFILE_FICLONE
        })
        await fs.rename(partial, target)
    } catch(err) {
        await fs.remove(partial)
        throw err
    }
    return target
}
