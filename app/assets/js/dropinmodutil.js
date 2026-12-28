const fs        = require('fs-extra')
const os        = require('os')
const path      = require('path')
const zlib      = require('zlib')
const { promisify } = require('util')
const StreamZip = require('node-stream-zip')
const semver    = require('semver')
const { execFileSync } = require('child_process')
const { ipcRenderer, shell, webUtils } = require('electron')
const { SHELL_OPCODE } = require('./ipcconstants')
const { SHADER_CONFIG_ENCODING, readShaderName, writeShaderName } = require('./packstore')
const CustomVersions = require('./customversions')
const { safePath } = require('./mrpack')
const { unpack } = require('./packinstall')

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
const OPTIONS_ASIDE = 'options.txt.mods'
// The lines of options.txt that say which resource packs are on.
const PACK_OPTION = /^(resourcePacks|incompatibleResourcePacks):/
const SAVES_DIR = 'saves'
// Every world has this file, and nothing else does.
const LEVEL = 'level.dat'
const LEVEL_LIMIT = 64 * 1024 * 1024
// How deep a world may lie in a dropped folder, such as Map/saves/World.
const WORLD_DEPTH = 3
const BACKUP_DIR = 'backups'
const SCREENSHOT_DIR = 'screenshots'
const SERVER_LIST = 'servers.dat'
// Minecraft writes this when it runs, so a version without it was never played.
const GAME_LOG = path.join('logs', 'latest.log')
// An empty file for each running game, named after its process id.
const GAME_RECORD = /^\.running-(\d+)$/
// Only folders named like this are ours to delete, Minecraft and the player also use the backups folder.
const BACKUP_NAME = /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d(_auto)?$/
const UNFINISHED_BACKUP = /^\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d(_auto)?\.partial$/
const AUTO_BACKUP = '_auto'
const AUTO_BACKUPS_KEPT = 3
// What an automatic backup has to leave free on the drive.
const KEEP_FREE = 5e9
// The mods and loader of the last start.
const STARTED_WITH = '.started-with.json'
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
    instanceDir = path.join(instanceDir, 'config')

    let optionsShaders;
    if (usingFabricLoader) {
        optionsShaders = path.join(instanceDir, SHADER_CONFIG_FABRIC)
    } else {
        optionsShaders = path.join(instanceDir, SHADER_CONFIG_FORGE)
    }
    if(fs.existsSync(optionsShaders)){
        const buf = fs.readFileSync(optionsShaders, SHADER_CONFIG_ENCODING)
        const match = SHADER_OPTION.exec(buf)
        const enabled = SHADER_TOGGLE.exec(buf)
        // Iris and Oculus treat a missing enableShaders line as true.
        if (enabled?.[1] == "false") {
            return 'OFF'
        } else {
            if(match != null){
                return readShaderName(match[1])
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
    const stored = writeShaderName(pack)
    let buf
    if(fs.existsSync(optionsShaders)){
        buf = fs.readFileSync(optionsShaders, SHADER_CONFIG_ENCODING)
        const set = (regex, line) => buf = regex.test(buf) ? buf.replace(regex, () => line) : `${buf}\n${line}`
        set(SHADER_OPTION, `shaderPack=${stored}`)
        set(SHADER_TOGGLE, `enableShaders=${pack == 'OFF' ? 'false' : 'true'}`)
    } else {
        buf = `shaderPack=${stored}\nenableShaders=${pack == 'OFF' ? 'false' : 'true'}`
    }
    fs.writeFileSync(optionsShaders, buf, SHADER_CONFIG_ENCODING)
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

// Follows links, so the copy holds the files themselves.
// FICLONE shares disk space where the file system can, such as APFS, and copies elsewhere.
async function copyTree(source, target) {
    await fs.promises.cp(await fs.realpath(source), target, {
        recursive: true,
        dereference: true,
        preserveTimestamps: true,
        mode: fs.constants.COPYFILE_FICLONE
    })
}

/**
 * Copy the entries of one folder that another does not have yet. Each one is built in the
 * staging folder and then renamed into place, so the game never sees a half-written one.
 *
 * @returns {Promise<string[]>} The names that were added.
 */
async function copyMissing(source, target, staging, skip = () => false) {
    if(!await fs.pathExists(source)) return []
    const added = []
    for(const name of await fs.readdir(source)){
        if(name.startsWith('.') || skip(name) || await fs.pathExists(path.join(target, name))) continue
        const part = path.join(staging, name)
        await copyTree(path.join(source, name), part)
        await fs.move(part, path.join(target, name))
        added.push(name)
    }
    return added
}

// Files are built in this folder and then renamed into place, so the game never sees a half-written one.
async function withStaging(dir, task) {
    const staging = path.join(dir, '.copying')
    await fs.emptyDir(staging)
    try {
        return await task(staging)
    } finally {
        await fs.remove(staging)
    }
}

// The source's options with the target's own choice of resource packs.
function keepPackChoice(options, current) {
    const lines = buffer => buffer.toString().split(/\r?\n/).filter(Boolean)
    const kept = lines(current ?? '').filter(line => PACK_OPTION.test(line))
    return Buffer.from([...lines(options).filter(line => !PACK_OPTION.test(line)), ...kept, ''].join('\n'))
}

exports.hasGameSettings = function(instanceDir) {
    return fs.existsSync(path.join(instanceDir, GAME_OPTIONS))
}

/**
 * Copy keybinds and game options from one version into another, and on request the added
 * packs and the chosen shader. Packs made for an older version can break a newer one, so they
 * stay behind unless asked for.
 * The target keeps a backup of its options and every pack it already has. Running it twice changes nothing.
 * 
 * @param {{dir: string, fabric: boolean, shipped: Set<string>}} from The source version. shipped holds the
 * paths it downloads by itself, such as shaderpacks/X.zip, which are not copied.
 * @param {{dir: string, fabric: boolean, shipped: Set<string>}} to The target version.
 * @param {boolean} [includePacks] Also copy resource packs, shaders and which of them are on.
 * @returns {Promise<number>} How many packs were added.
 */
exports.copyGameSettings = (from, to, includePacks = false) => withStaging(to.dir, async staging => {
    let added = 0
    for(const dir of includePacks ? [RESOURCEPACK_DIR, SHADER_DIR] : []){
        const names = await copyMissing(path.join(from.dir, dir), path.join(to.dir, dir), staging, name => from.shipped.has(`${dir}/${name}`))
        // A .txt next to a shader pack holds that pack's settings, it is not a pack.
        added += names.filter(name => !name.endsWith('.txt')).length
    }

    const theirs = exports.hasGameSettings(from.dir) ? await fs.readFile(path.join(from.dir, GAME_OPTIONS)) : null
    const target = path.join(to.dir, GAME_OPTIONS)
    const current = await fs.pathExists(target) ? await fs.readFile(target) : null
    const options = includePacks ? theirs : theirs && keepPackChoice(theirs, current)
    if(options && !current?.equals(options)){
        if(current != null){
            await fs.writeFile(path.join(to.dir, `options-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`), current)
        }
        const part = path.join(staging, GAME_OPTIONS)
        await fs.writeFile(part, options)
        await fs.rename(part, target)
    }

    const shader = includePacks ? exports.getEnabledShaderpack(from.dir, from.fabric) : 'OFF'
    // A shipped pack is only downloaded at the next launch.
    if(shader !== 'OFF' && (to.shipped.has(`${SHADER_DIR}/${shader}`) || await fs.pathExists(path.join(to.dir, SHADER_DIR, shader)))){
        exports.setEnabledShaderpack(to.dir, shader, to.fabric)
    }

    return added
})

/** Keep the game's options before a start without mods, which forgets the keys and packs of the mods. */
exports.setOptionsAside = function(instanceDir) {
    const options = path.join(instanceDir, GAME_OPTIONS)
    const aside = path.join(instanceDir, OPTIONS_ASIDE)
    if(!fs.existsSync(options) || fs.existsSync(aside)) return
    // Half a copy must never come back.
    fs.copySync(options, `${aside}.partial`)
    fs.renameSync(`${aside}.partial`, aside)
}

/** Put back the options that setOptionsAside kept, if any. */
exports.bringOptionsBack = function(instanceDir) {
    const aside = path.join(instanceDir, OPTIONS_ASIDE)
    if(fs.existsSync(aside)) fs.moveSync(aside, path.join(instanceDir, GAME_OPTIONS), { overwrite: true })
}

/**
 * Note a started game in its folder until it closes, for a later run of the launcher.
 *
 * @param {string} instanceDir The version's game folder.
 * @param {import('child_process').ChildProcess} child The game.
 * @param {function(number)} [onPlayed] Told the seconds of every game that turns out to be over.
 */
exports.recordGame = function(instanceDir, child, onPlayed = () => {}) {
    // Java could not be started.
    if(!child.pid) return
    child.on('close', () => onPlayed(exports.takePlayTime(instanceDir, child.pid)))
    try {
        onPlayed(exports.takePlayTime(instanceDir))
        fs.writeFileSync(path.join(instanceDir, `.running-${child.pid}`), '')
    } catch(err) {
        // The game already runs, so this must not fail the launch.
        console.warn('Could not record the running game', err)
    }
}

function isRecordAlive(instanceDir, name) {
    const pid = GAME_RECORD.exec(name)[1]
    try {
        if(fs.statSync(path.join(instanceDir, name)).mtimeMs < Date.now() - os.uptime() * 1000) return false
        process.kill(Number(pid), 0)
        // Another program may have been given the number after the game closed.
        const windows = process.platform === 'win32'
        const running = String(windows
            ? execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 3000 })
            : execFileSync('ps', ['-ww', '-o', 'args=', '-p', pid], { timeout: 3000 }))
        // ps shows the whole command, which names the version's folder. tasklist names only the program.
        return /java/i.test(running) && (windows || running.includes(path.basename(instanceDir)))
    } catch(err) {
        return false
    }
}

/**
 * Remove the notes of the games that are over, and tell how long those ran. A note goes before its
 * time is returned, so no time is counted twice.
 *
 * shortcut: time the computer sleeps in the middle of a game counts too, count it apart if players mind.
 *
 * @param {string} instanceDir The version's game folder.
 * @param {number} [closedNow] The process of a game that closed this moment.
 * @returns {number} Seconds.
 */
exports.takePlayTime = function(instanceDir, closedNow) {
    let seconds = 0
    try {
        for(const name of fs.readdirSync(instanceDir)){
            const pid = Number(GAME_RECORD.exec(name)?.[1])
            if(!pid || pid !== closedNow && isRecordAlive(instanceDir, name)) continue
            const record = path.join(instanceDir, name)
            const started = fs.statSync(record).mtimeMs
            // The launcher was not there when this game closed, but the game's last log line was.
            const ended = pid === closedNow ? Date.now() : fs.statSync(path.join(instanceDir, GAME_LOG), { throwIfNoEntry: false })?.mtimeMs ?? 0
            fs.removeSync(record)
            seconds += Math.max(0, ended - started) / 1000
        }
    } catch(err) {
        console.warn('Could not read how long the game ran', instanceDir, err)
    }
    return seconds
}

/**
 * Whether a game runs from this folder, also one that an earlier run of the launcher started.
 *
 * @param {string} instanceDir The version's game folder.
 * @returns {boolean}
 */
exports.isGameAlive = function(instanceDir) {
    return fs.existsSync(instanceDir) && fs.readdirSync(instanceDir).some(name => GAME_RECORD.test(name) && isRecordAlive(instanceDir, name))
}

/**
 * @param {string} instanceDir The version's game folder.
 * @returns {Promise<number>} How many worlds it has.
 */
exports.countWorlds = async function(instanceDir) {
    return (await worldsIn(path.join(instanceDir, SAVES_DIR))).length
}

/**
 * @param {string} instanceDir The version's game folder.
 * @returns {Promise<number>} How many screenshots it has.
 */
exports.countScreenshots = async function(instanceDir) {
    const screenshots = path.join(instanceDir, SCREENSHOT_DIR)
    if(!await fs.pathExists(screenshots)) return 0
    return (await fs.readdir(screenshots)).filter(name => !name.startsWith('.')).length
}

/** The screenshots of a version as { file, name, at }, in no order. */
exports.listScreenshots = async function(instanceDir) {
    const dir = path.join(instanceDir, SCREENSHOT_DIR)
    if(!await fs.pathExists(dir)) return []
    const names = (await fs.readdir(dir)).filter(name => /^[^.].*\.(png|jpe?g)$/i.test(name))
    const shots = await Promise.all(names.map(async name => {
        const file = path.join(dir, name)
        // A copied file has a new date, but the game writes the real one into the name.
        const [, day, ...time] = /^(\d{4}-\d\d-\d\d)_(\d\d)\.(\d\d)\.(\d\d)/.exec(name) ?? []
        const at = day ? new Date(`${day}T${time.join(':')}`).getTime() : NaN
        const stat = await fs.stat(file).catch(() => null)
        return stat?.isFile() && { file, name, at: at || stat.mtimeMs }
    }))
    return shots.filter(Boolean)
}

// Clears what was left behind when the launcher was closed in the middle of a copy.
async function readyBackupDir(instanceDir){
    const backups = path.join(instanceDir, BACKUP_DIR)
    await fs.ensureDir(backups)
    for(const name of await fs.readdir(backups)){
        if(UNFINISHED_BACKUP.test(name)) await fs.remove(path.join(backups, name))
    }
    return backups
}

/**
 * Copy the saves folder, or one world of it, into a folder in backups named after the local time.
 * It only gets that name once the copy is complete.
 *
 * @param {string} instanceDir The version's game folder.
 * @param {{suffix?: string, world?: string}} options Added to the name, and the folder of the only world to copy.
 * @returns {Promise<string>} The folder holding the backup.
 */
exports.backupWorlds = async function(instanceDir, { suffix = '', world = '' } = {}) {
    const backups = await readyBackupDir(instanceDir)
    // Such as 2026-12-26_11-15-30.
    const target = path.join(backups, new Date().toLocaleString('sv-SE').replace(' ', '_').replace(/:/g, '-') + suffix)
    const partial = `${target}.partial`
    try {
        await copyTree(path.join(instanceDir, SAVES_DIR, world), path.join(partial, world))
        await fs.rename(partial, target)
    } catch(err) {
        await fs.remove(partial)
        throw err
    }
    return target
}

// Whether a copy takes no space until the world changes, as on APFS.
exports.sharesSpace = async function(file, dir) {
    const probe = path.join(dir, `.probe-${process.pid}`)
    try {
        await fs.promises.copyFile(file, probe, fs.constants.COPYFILE_FICLONE_FORCE)
        return true
    } catch(_) {
        return false
    } finally {
        await fs.remove(probe)
    }
}

async function checkSpace(instanceDir){
    const backups = await readyBackupDir(instanceDir)
    const saves = path.join(instanceDir, SAVES_DIR)
    const [world] = await worldsIn(saves)
    const size = await exports.sharesSpace(path.join(saves, world, 'level.dat'), backups) ? 0 : await folderSize(saves)
    const { bavail, bsize } = await fs.promises.statfs(backups)
    const space = { needed: size + KEEP_FREE, free: bavail * bsize }
    if(space.free < space.needed) throw Object.assign(new Error('Not enough free space for a backup.'), { space })
}

/**
 * Back up the worlds without the player asking. Only the newest few of these are kept.
 * The error has space, in bytes, when the drive would be left too full.
 */
exports.autoBackupWorlds = async function(instanceDir) {
    await checkSpace(instanceDir)
    await exports.backupWorlds(instanceDir, { suffix: AUTO_BACKUP })
    const old = (await backupNames(instanceDir)).filter(name => name.endsWith(AUTO_BACKUP)).slice(AUTO_BACKUPS_KEPT)
    for(const name of old){
        await fs.remove(path.join(instanceDir, BACKUP_DIR, name)).catch(err => console.warn('Could not clear an old backup', err))
    }
}

/**
 * Whether the worlds are about to be opened with other mods than last time, and no backup has them as they are.
 *
 * @param {string} instanceDir The version's game folder.
 * @param {string[]} setup What names the mods and the loader of this start.
 * @returns {Promise<boolean>}
 */
exports.needsBackup = async function(instanceDir, setup) {
    const before = await fs.readJson(path.join(instanceDir, STARTED_WITH)).catch(() => null)
    if(JSON.stringify(before) === JSON.stringify(setup)) return false
    const worlds = await worldsIn(path.join(instanceDir, SAVES_DIR))
    const [newest] = await backupNames(instanceDir)
    // Minecraft writes level.dat each time it saves a world.
    const level = (...folder) => fs.readFile(path.join(instanceDir, ...folder, 'level.dat')).catch(() => null)
    for(const world of worlds){
        const [now, saved] = await Promise.all([level(SAVES_DIR, world), newest && level(BACKUP_DIR, newest, world)])
        if(!now || !saved || !now.equals(saved)) return true
    }
    return false
}

/** Remember the mods and the loader of a start, for needsBackup. */
exports.recordSetup = function(instanceDir, setup) {
    fs.outputJsonSync(path.join(instanceDir, STARTED_WITH), setup)
}

// The names in a folder of saves that are worlds.
async function worldsIn(saves){
    if(!await fs.pathExists(saves)) return []
    const names = await fs.readdir(saves)
    const worlds = await Promise.all(names.map(name => fs.pathExists(path.join(saves, name, 'level.dat'))))
    return names.filter((_, i) => worlds[i])
}

const gunzip = promisify(zlib.gunzip)

/** Where the value of a named tag starts in NBT, Minecraft's own data format, or -1. */
function tagValue(data, type, name, from = 0){
    const tag = Buffer.from([type, 0, name.length, ...Buffer.from(name)])
    const start = data.indexOf(tag, from)
    return start < 0 ? -1 : start + tag.length
}

/**
 * What a level.dat says about its world. null stands for what it leaves out, minecraft was added in 1.9.
 *
 * @param {Buffer} packed
 * @returns {Promise<{played: bigint|null, name: string|null, minecraft: string|null}>}
 */
async function readLevel(packed){
    // A world can come from anywhere, and a small file can unpack to a huge one.
    const data = await gunzip(packed, { maxOutputLength: LEVEL_LIMIT })
    const text = at => at < 0 ? null : data.toString('utf8', at + 2, at + 2 + data.readUInt16BE(at))
    const played = tagValue(data, 4, 'LastPlayed')
    const version = tagValue(data, 10, 'Version')
    return {
        played: played < 0 ? null : data.readBigInt64BE(played),
        // Map makers colour the name.
        name: text(tagValue(data, 8, 'LevelName'))?.replace(/\u00a7./g, '').trim() || null,
        minecraft: version < 0 ? null : text(tagValue(data, 8, 'Name', version))
    }
}

/** The worlds of a version, the last played first. played is 0 for one that cannot be read or was never opened. */
async function readWorlds(instanceDir){
    const saves = path.join(instanceDir, SAVES_DIR)
    const worlds = await Promise.all((await worldsIn(saves)).map(async folder => {
        const dir = path.join(saves, folder)
        const level = await fs.readFile(path.join(dir, LEVEL)).then(readLevel).catch(() => null)
        return { folder, dir, name: level?.name ?? folder, minecraft: level?.minecraft ?? null, played: Number(level?.played ?? 0) }
    }))
    return worlds.sort((a, b) => b.played - a.played)
}

/**
 * @param {string} instanceDir The version's game folder.
 * @returns {Promise<{folder: string, name: string}|null>} The world that was played last. One that cannot be read is left out.
 */
exports.lastWorld = async function(instanceDir) {
    const [last] = await readWorlds(instanceDir)
    return last?.played ? { folder: last.folder, name: last.name } : null
}

/**
 * The worlds of a version as readWorlds gives them, each with its picture as a data URL and
 * the names of the backups that hold it, newest first.
 *
 * @param {string} instanceDir The version's game folder.
 * @returns {Promise<{folder: string, dir: string, name: string, minecraft: string|null, played: number, icon: string|null, backups: string[]}[]>}
 */
exports.listWorlds = async function(instanceDir) {
    const saved = await Promise.all((await backupNames(instanceDir)).map(async name => ({ name, worlds: await worldsIn(path.join(instanceDir, BACKUP_DIR, name)) })))
    return Promise.all((await readWorlds(instanceDir)).map(async world => ({
        ...world,
        icon: await readWorldIcon(path.join(world.dir, 'icon.png')).catch(() => null),
        backups: saved.filter(({ worlds }) => worlds.includes(world.folder)).map(({ name }) => name)
    })))
}

async function readWorldIcon(file){
    if((await fs.stat(file)).size > PACK_FILE_LIMIT) return null
    return `data:image/png;base64,${await fs.readFile(file, 'base64')}`
}

/** The bytes in a folder. */
const folderSize = exports.folderSize = async function(dir) {
    let total = 0
    for(const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true })){
        if(entry.isFile()) total += (await fs.stat(path.join(entry.parentPath, entry.name))).size
    }
    return total
}

// Newest first. Other things in the folder are left out.
async function backupNames(instanceDir){
    const backups = path.join(instanceDir, BACKUP_DIR)
    if(!await fs.pathExists(backups)) return []
    return (await fs.readdir(backups, { withFileTypes: true }))
        .filter(entry => entry.isDirectory() && BACKUP_NAME.test(entry.name))
        .map(entry => entry.name)
        .sort()
        .reverse()
}

/**
 * The backups of the worlds, newest first. auto is set on those the player did not ask for.
 *
 * @param {string} instanceDir The version's game folder.
 * @returns {Promise<{name: string, dir: string, auto: boolean, worlds: string[], size: number}[]>}
 */
exports.listBackups = async function(instanceDir) {
    return Promise.all((await backupNames(instanceDir)).map(async name => {
        const dir = path.join(instanceDir, BACKUP_DIR, name)
        return { name, dir, auto: name.endsWith(AUTO_BACKUP), worlds: await worldsIn(dir), size: await folderSize(dir) }
    }))
}

/**
 * The backups the player made that no world needs to keep its newest few. A backup of one world
 * must not push out the backups of another.
 *
 * @param {Object[]} backups What listBackups returned.
 * @param {number} keep How many each world keeps.
 */
exports.backupsToClear = function(backups, keep) {
    const made = backups.filter(backup => !backup.auto)
    const newest = world => made.filter(({ worlds }) => worlds.includes(world)).slice(0, keep)
    return made.filter(backup => !backup.worlds.some(world => newest(world).includes(backup)))
}

/**
 * Copy one world out of a backup, beside the worlds already there. Nothing is replaced:
 * a taken name gets a number.
 *
 * @param {string} instanceDir The version's game folder.
 * @param {string} backup A name from listBackups.
 * @param {string} world One of that backup's worlds.
 * @returns {Promise<string>} The folder name the world was restored under.
 */
exports.restoreWorld = async function(instanceDir, backup, world) {
    if(!BACKUP_NAME.test(backup) || world !== path.basename(world) || world === '..') throw new Error('Not a world in a backup.')
    return withStaging(instanceDir, async staging => {
        await copyTree(path.join(instanceDir, BACKUP_DIR, backup, world), path.join(staging, world))
        return moveIntoSaves(instanceDir, path.join(staging, world), world)
    })
}

/** Nothing is replaced: a taken name gets a number. */
async function moveIntoSaves(instanceDir, from, world){
    const saves = path.join(instanceDir, SAVES_DIR)
    await fs.ensureDir(saves)
    let name = world
    for(let n = 2; await fs.pathExists(path.join(saves, name)); n++) name = `${world} (${n})`
    await fs.move(from, path.join(saves, name))
    return name
}

/** The folders of a downloaded map that hold a world. One inside another world belongs to that one. */
async function worldFolders(dir, depth = WORLD_DEPTH){
    const entries = await fs.readdir(dir, { withFileTypes: true })
    if(entries.some(entry => entry.isFile() && entry.name === LEVEL)) return [dir]
    if(depth === 0) return []
    const inside = entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))
    return (await Promise.all(inside.map(entry => worldFolders(path.join(dir, entry.name), depth - 1).catch(() => [])))).flat()
}

async function worldsInZip(zip){
    // Some zips made on Windows have "\" in their paths.
    const entries = Object.values(await zip.entries()).map(({ name, size }) => ({ entry: name, size, path: name.replaceAll('\\', '/') }))
        .filter(({ path: name }) => !name.endsWith('/') && !name.startsWith('__MACOSX/'))
    const roots = entries.filter(({ path: name }) => path.posix.basename(name) === LEVEL).map(({ path: name }) => name.slice(0, -LEVEL.length))
    return roots.filter(root => !roots.some(other => other !== root && root.startsWith(other))).map(root => ({
        root,
        files: entries.filter(({ path: name }) => name.startsWith(root)).map(entry => ({ ...entry, path: safePath(entry.path.slice(root.length)) }))
    }))
}

async function readEntry(zip, entry){
    const chunks = []
    let size = 0
    // The zip library trusts the size that some entries state, so it is counted here.
    for await (const chunk of await zip.stream(entry)){
        size += chunk.length
        if(size > LEVEL_LIMIT) throw new Error(`${entry} is too large.`)
        chunks.push(chunk)
    }
    return Buffer.concat(chunks)
}

/**
 * Find the worlds in a downloaded map and change nothing. A map can come from anyone.
 *
 * @param {string} source A zip, or the folder it was unpacked to.
 * @returns {Promise<{source: string, folder: string, title: string, minecraft: string|null, size: number, files?: Object[]}[]>}
 *   For addWorlds. files is there for a zip, any other source is the folder of the world itself.
 */
exports.findWorlds = async function(source) {
    // Bedrock Edition has another kind of level.dat, which is not packed.
    const levelOf = packed => readLevel(packed).catch(() => null)
    const describe = (name, level, rest) => {
        const folder = name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '').slice(0, 100).replace(/^[. ]+|[. ]+$/g, '') || 'World'
        return { folder, title: level.name ?? folder, minecraft: level.minecraft, ...rest }
    }
    if((await fs.stat(source)).isDirectory()){
        const found = await Promise.all((await worldFolders(source)).map(async dir => {
            const level = await levelOf(await fs.readFile(path.join(dir, LEVEL)))
            return level && describe(path.basename(dir), level, { source: dir, size: await folderSize(dir) })
        }))
        return found.filter(Boolean)
    }
    // Names are checked by safePath, and only those that would be used.
    const zip = new StreamZip.async({ file: source, skipEntryNameValidation: true })
    try {
        const found = []
        for(const { root, files } of await worldsInZip(zip)){
            const level = await levelOf(await readEntry(zip, files.find(file => file.path === LEVEL).entry))
            const name = root ? path.posix.basename(root) : path.basename(source).replace(/\.zip$/i, '')
            if(level) found.push(describe(name, level, { source, size: files.reduce((sum, { size }) => sum + size, 0), files }))
        }
        return found
    } finally {
        await zip.close().catch(() => {})
    }
}

/**
 * Put worlds beside the ones a version has. They appear once all of them are complete.
 * The error has space, in bytes, when they do not fit on the drive.
 *
 * @param {string} instanceDir The version's game folder.
 * @param {Object[]} worlds What findWorlds returned.
 * @returns {Promise<string[]>} Their folder names.
 */
exports.addWorlds = async function(instanceDir, worlds) {
    await fs.ensureDir(instanceDir)
    const { bavail, bsize } = await fs.promises.statfs(instanceDir)
    const space = { needed: worlds.reduce((sum, { size }) => sum + size, 0), free: bavail * bsize }
    if(space.free < space.needed) throw Object.assign(new Error('Not enough free space for the map.'), { space })
    return withStaging(instanceDir, async staging => {
        for(const [i, { source, files }] of worlds.entries()){
            const to = path.join(staging, String(i))
            if(!files){
                await fs.promises.cp(source, to, {
                    recursive: true,
                    mode: fs.constants.COPYFILE_FICLONE,
                    // A link could bring in files from anywhere.
                    filter: async file => !(await fs.lstat(file)).isSymbolicLink()
                })
                continue
            }
            const zip = new StreamZip.async({ file: source, skipEntryNameValidation: true })
            try {
                for(const file of files) await unpack(zip, file, path.join(to, file.path), new AbortController().signal)
            } finally {
                await zip.close().catch(() => {})
            }
        }
        const names = []
        for(const [i, { folder }] of worlds.entries()) names.push(await moveIntoSaves(instanceDir, path.join(staging, String(i)), folder))
        return names
    })
}

/** Move a file or folder to the trash, and throw when the system will not. */
exports.trash = async function(target) {
    const res = await ipcRenderer.invoke(SHELL_OPCODE.TRASH_ITEM, target)
    if(!res.result) throw new Error(res.error?.message ?? 'Could not move it to the trash.')
}

/**
 * Find what to offer before a version is played for the first time: the older version
 * that was played most recently. Versions the distribution dropped count too.
 *
 * @param {string} instancesDir The folder holding every version's game folder.
 * @param {string} targetId The version about to start.
 * @param {string} targetVersion Its Minecraft version.
 * @returns {{id: string, dir: string} | null}
 */
exports.findVersionToBringFrom = function(instancesDir, targetId, targetVersion) {
    if(!fs.existsSync(instancesDir) || fs.existsSync(path.join(instancesDir, targetId, GAME_LOG))) return null
    const played = []
    // The player's own versions are copied from only when asked, their worlds may be modded.
    for(const id of fs.readdirSync(instancesDir).filter(id => !CustomVersions.isCustomId(id))){
        // Folders are named after their version, such as PlayClan-1.21.4.
        const version = semver.coerce(id)
        const log = path.join(instancesDir, id, GAME_LOG)
        if(version && semver.lt(version, semver.coerce(targetVersion)) && fs.existsSync(log)){
            played.push({ id, dir: path.join(instancesDir, id), at: fs.statSync(log).mtimeMs })
        }
    }
    return played.sort((a, b) => b.at - a.at)[0] ?? null
}

/** Where the official Minecraft Launcher keeps the game, on each system. */
exports.officialMinecraftDir = function(platform = process.platform, env = process.env, home = os.homedir()) {
    if(platform === 'win32') return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), '.minecraft')
    if(platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'minecraft')
    return path.join(home, '.minecraft')
}

/** Whether a game folder holds settings or a world that could be copied out of it. */
exports.hasSomethingToImport = async function(dir) {
    // A folder that cannot be read has nothing to offer, and must not stop a launch.
    try {
        return await exports.countWorlds(dir) > 0 || exports.hasGameSettings(dir)
    } catch(err) {
        console.warn('Could not look into the game folder', dir, err)
        return false
    }
}

/**
 * The game folder that a player means by a folder. Other launchers, such as Prism, keep it one level further in.
 *
 * @returns {Promise<string|null>} Null when there is nothing in it to bring over.
 */
exports.findGameFolder = async function(dir) {
    for(const candidate of [dir, path.join(dir, '.minecraft'), path.join(dir, 'minecraft')]){
        const filled = await Promise.all([SCREENSHOT_DIR, RESOURCEPACK_DIR, SHADER_DIR].map(async name =>
            (await fs.readdir(path.join(candidate, name)).catch(() => [])).some(file => !file.startsWith('.'))))
        if(filled.includes(true) || fs.existsSync(path.join(candidate, SERVER_LIST)) || await exports.hasSomethingToImport(candidate)) return candidate
    }
    return null
}

/** Whether any version was ever played in this launcher. */
exports.hasPlayed = function(instancesDir) {
    return fs.existsSync(instancesDir) && fs.readdirSync(instancesDir).some(id => !CustomVersions.isCustomId(id) && fs.existsSync(path.join(instancesDir, id, GAME_LOG)))
}

/**
 * Copy what a player would miss into a version they have not played: settings, worlds,
 * screenshots, the server list and, on request, packs. The source is only read.
 *
 * @param {{dir: string, fabric: boolean, shipped: Set<string>}} from See copyGameSettings.
 * @param {{dir: string, fabric: boolean, shipped: Set<string>}} to The version about to start.
 * @param {boolean} [includePacks] See copyGameSettings.
 */
exports.bringOver = async function(from, to, includePacks = false) {
    if(includePacks || exports.hasGameSettings(from.dir)) await exports.copyGameSettings(from, to, includePacks)

    await withStaging(to.dir, async staging => {
        for(const dir of [SAVES_DIR, SCREENSHOT_DIR]){
            await copyMissing(path.join(from.dir, dir), path.join(to.dir, dir), staging)
        }
        // In a version never played, a server list already here is the one the launcher downloaded.
        // In a played one it is the player's, and stays.
        const servers = path.join(from.dir, SERVER_LIST)
        if(await fs.pathExists(servers) && !(fs.existsSync(path.join(to.dir, GAME_LOG)) && fs.existsSync(path.join(to.dir, SERVER_LIST)))){
            await copyTree(servers, path.join(staging, SERVER_LIST))
            await fs.rename(path.join(staging, SERVER_LIST), path.join(to.dir, SERVER_LIST))
        }
    })
}
