// Reads the instances of the Modrinth App and copies them. Nothing of the app's is ever changed.
// https://github.com/modrinth/code/tree/main/packages/app-lib/migrations
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const { DatabaseSync } = require('node:sqlite')

const { sharesSpace } = require('./dropinmodutil')
const { LOADER_IDS, OWN, parseDependencies } = require('./mrpack')
const PackInstall = require('./packinstall')

const DATABASE = 'app.db'
// Logs are of no use in a new place. The rest are this launcher's own notes and what a crashed copy left.
const SKIPPED = /^(logs|crash-reports|\.copying|\.running-\d+|\.started-with\.json)$/
const MOD = /^mods\/[^/]+\.jar(\.disabled)?$/i

// Mid 2026 the app split its profiles into several tables.
const INSTANCES = `SELECT i.path, i.name, i.install_stage AS stage, c.game_version AS minecraft, c.loader, c.loader_version AS version,
        l.link_kind AS kind, l.modrinth_project_id AS project, l.modrinth_version_id AS packVersion
    FROM instances i JOIN instance_content_sets c ON c.id = i.applied_content_set_id
    LEFT JOIN instance_links l ON l.instance_id = i.id ORDER BY i.last_played DESC, i.name`
const PROFILES = `SELECT path, name, install_stage AS stage, game_version AS minecraft, mod_loader AS loader, mod_loader_version AS version,
        CASE WHEN linked_project_id IS NOT NULL AND linked_version_id <> '' THEN 'modrinth_modpack' END AS kind,
        linked_project_id AS project, linked_version_id AS packVersion
    FROM profiles ORDER BY last_played DESC, name`

// How instances are started. What an instance leaves open comes from the app's own settings.
const OVERRIDES = 'SELECT i.path, json(o.overrides) AS overrides FROM instances i JOIN instance_launch_overrides o ON o.instance_id = i.id'
const OLD_OVERRIDES = `SELECT path, override_java_path AS java, json(override_extra_launch_args) AS args, json(override_custom_env_vars) AS env,
        override_mc_memory_max AS memory, override_mc_force_fullscreen AS fullscreen, override_mc_game_resolution_x AS width, override_mc_game_resolution_y AS height,
        coalesce(override_hook_pre_launch, '') || coalesce(override_hook_wrapper, '') || coalesce(override_hook_post_exit, '') AS hooks
    FROM profiles`
const DEFAULTS = `SELECT json(extra_launch_args) AS args, json(custom_env_vars) AS env, mc_memory_max AS memory, mc_force_fullscreen AS fullscreen,
        mc_game_resolution_x AS width, mc_game_resolution_y AS height,
        coalesce(hook_pre_launch, '') || coalesce(hook_wrapper, '') || coalesce(hook_post_exit, '') AS hooks
    FROM settings`

/** Where the app keeps its things, or null when it was never used here. */
exports.findDir = function(platform = process.platform, env = process.env, home = os.homedir()) {
    const candidates = platform === 'win32' ? [env.APPDATA ?? path.join(home, 'AppData', 'Roaming')]
        : platform === 'darwin' ? [path.join(home, 'Library', 'Application Support')]
            : [env.XDG_DATA_HOME || path.join(home, '.local', 'share'), path.join(home, '.var', 'app', 'com.modrinth.ModrinthApp', 'data')]
    return candidates.map(dir => path.join(dir, 'ModrinthApp')).find(dir => fs.existsSync(path.join(dir, DATABASE))) ?? null
}

function isAlive(pid){
    try {
        process.kill(pid, 0)
        return true
    } catch(err) {
        return err.code === 'EPERM'
    }
}

/** What an instance runs on, or null for what this launcher does not have, such as a snapshot. */
function setup({ minecraft, loader, version }){
    const id = Object.keys(LOADER_IDS).find(key => LOADER_IDS[key] === loader)
    if(!id && loader !== 'vanilla') return null
    try {
        return parseDependencies({ minecraft, ...(id && { [id]: version }) })
    } catch(_) {
        return null
    }
}

// An instance with none of its own is stored with an empty list.
const listOf = json => {
    const list = JSON.parse(json ?? 'null')
    return list?.length ? list : undefined
}

function fromRow({ java, args, env, memory, fullscreen, width, height, hooks }){
    return { java, args: listOf(args), env: listOf(env), memory, fullscreen, size: width && height ? [width, height] : undefined, hooks }
}

function fromOverrides({ java_path: java, extra_launch_args: args, custom_env_vars: env, memory, force_fullscreen: fullscreen, game_resolution: size, hooks }){
    return { java, args, env, memory: memory?.maximum, fullscreen, size, hooks: Object.values(hooks ?? {}).some(Boolean) }
}

/**
 * What to take over from how the app starts an instance. What the player never changed in the app is left out,
 * so this launcher's own defaults stay.
 */
function launchSettings(own, app){
    const args = own.args ?? app.args ?? []
    // Here the memory has a place of its own, and the last one given is the one Java uses.
    const given = args.map(arg => /^-Xmx(\d+)([kmgt])?$/i.exec(arg)).findLast(Boolean)
    const inArgs = given && Math.floor(given[1] * { k: 2 ** 10, m: 2 ** 20, g: 2 ** 30, t: 2 ** 40 }[given[2]?.toLowerCase()] / 2 ** 20)
    const memory = inArgs || (own.memory ?? (app.memory !== 2048 ? app.memory : undefined))
    const options = args.filter(arg => !/^-Xm[xs]/i.test(arg))
    const env = (own.env ?? app.env ?? []).filter(([name]) => /^[^=\0]+$/.test(name))
    const size = own.size ?? (app.size && app.size.join() !== '854,480' ? app.size : undefined)
    return {
        ...(memory > 0 && { memory }),
        ...(own.java && { java: own.java }),
        ...(options.length && { args: options }),
        ...(env.length && { env: Object.fromEntries(env) }),
        ...((own.fullscreen ?? app.fullscreen) ? { fullscreen: true } : size && { width: size[0], height: size[1] }),
        // They can run any program, so they are only pointed out.
        ...((own.hooks || app.hooks) && { hooks: true })
    }
}

/** The settings of every instance, by its path. An app version that keeps them elsewhere must not stop the import. */
function readLaunchSettings(db, isNew){
    try {
        const app = fromRow(db.prepare(DEFAULTS).get())
        return new Map(db.prepare(isNew ? OVERRIDES : OLD_OVERRIDES).all()
            .map(row => [row.path, launchSettings(isNew ? fromOverrides(JSON.parse(row.overrides)) : fromRow(row), app)]))
    } catch(err) {
        console.warn('Could not read the settings of the Modrinth App', err)
        return new Map()
    }
}

/**
 * @param {string} appDir What findDir returned.
 * @returns {{dir: string, name: string, minecraft: string, loader: Object|null, project?: string, packVersion?: string, fromPack: boolean, launch: Object}[]}
 *   The one played last comes first. loader is null when this launcher cannot run the instance. launch is how it is started:
 *   memory in MB, java, args, env, fullscreen or width and height, and hooks when it runs commands. Only what was set.
 */
exports.listInstances = function(appDir) {
    const db = new DatabaseSync(path.join(appDir, DATABASE), { readOnly: true })
    try {
        const tables = new Set(db.prepare('SELECT name FROM sqlite_master WHERE type = \'table\'').all().map(({ name }) => name))
        const isNew = tables.has('instances')
        const rows = db.prepare(isNew ? INSTANCES : PROFILES).all()
        const launch = readLaunchSettings(db, isNew)
        const profiles = path.join(db.prepare('SELECT custom_dir FROM settings').get()?.custom_dir || appDir, 'profiles')
        return rows
            // A pack that is still arriving would be copied half.
            .filter(row => row.stage !== 'pack_installing' && row.path === path.basename(row.path) && !/^\.*$/.test(row.path) && fs.existsSync(path.join(profiles, row.path)))
            .map(row => {
                const known = setup(row)
                const linked = row.kind === 'modrinth_modpack'
                return {
                    dir: path.join(profiles, row.path),
                    name: row.name,
                    minecraft: row.minecraft,
                    loader: known?.loader ?? null,
                    ...(linked && { project: row.project, packVersion: row.packVersion }),
                    fromPack: linked || row.kind === 'imported_modpack',
                    launch: launch.get(row.path) ?? {}
                }
            })
    } finally {
        db.close()
    }
}

/**
 * Whether the app runs a game right now. An open world would be copied half-written.
 * shortcut: after the app crashed, another program may have the number of an old game until the app is opened again, compare start_time if that is ever reported
 */
exports.isPlaying = function(appDir) {
    const db = new DatabaseSync(path.join(appDir, DATABASE), { readOnly: true })
    try {
        return db.prepare('SELECT pid FROM processes').all().some(({ pid }) => isAlive(pid))
    } finally {
        db.close()
    }
}

/**
 * The files of an instance, with "/" in their paths. The app keeps some of them in a place that instances share
 * and leaves links to them, so links are followed. One that leads nowhere, or back to a folder above it, is left out.
 */
async function walk(dir, folder = '', above = []){
    const here = await fs.realpath(path.join(dir, folder))
    if(above.includes(here)) return []
    const names = (await fs.readdir(here)).filter(name => folder || !(SKIPPED.test(name) || OWN.test(name)))
    const found = await Promise.all(names.map(async name => {
        const inner = path.posix.join(folder, name)
        const stat = await fs.stat(path.join(dir, inner)).catch(err => {
            if(['ENOENT', 'ELOOP'].includes(err.code)) return null
            throw err
        })
        if(stat?.isDirectory()) return walk(dir, inner, [...above, here])
        return stat?.isFile() ? [{ path: inner, size: stat.size }] : []
    }))
    return found.flat()
}

/** @returns {Promise<{files: {path: string, size: number}[], mods: number, worlds: number, size: number}>} What an instance holds. */
exports.inspect = async function({ dir }) {
    const files = await walk(dir)
    return {
        files,
        mods: files.filter(file => MOD.test(file.path)).length,
        worlds: files.filter(file => /^saves\/[^/]+\/level\.dat$/.test(file.path)).length,
        size: files.reduce((sum, { size }) => sum + size, 0)
    }
}

/**
 * Copy an instance to a new game folder, which appears only once all of it is there.
 *
 * @param {Object} options
 * @param {Object} options.instance One of listInstances.
 * @param {string} options.instancesDir
 * @param {string} options.id Names the new game folder.
 * @param {{file: string, pack: Object}} [options.origin] The modpack it was made from, as mrpack.js read it. Lets it be updated later.
 * @param {AbortSignal} options.signal Stops the copy.
 * @param {(state: {done: number, total: number, received: number, size: number}) => void} [options.onProgress] Files and bytes, so far and in all.
 * @throws {Error} With code ENOSPC when it does not fit, or the reason of the signal.
 */
exports.copy = async function({ instance, instancesDir, id, origin, signal, onProgress = () => {} }) {
    const { files, size } = await exports.inspect(instance)
    await PackInstall.build(instancesDir, id, signal, async staging => {
        if(files.length && !await sharesSpace(path.join(instance.dir, files[0].path), staging)){
            const { bavail, bsize } = await fs.promises.statfs(staging)
            if(bavail * bsize < size) throw Object.assign(new Error('Not enough free space.'), { code: 'ENOSPC' })
        }
        const state = { done: 0, total: files.length, received: 0, size }
        for(const file of files){
            signal.throwIfAborted()
            const to = path.join(staging, file.path)
            await fs.ensureDir(path.dirname(to))
            await fs.promises.copyFile(path.join(instance.dir, file.path), to, fs.constants.COPYFILE_FICLONE)
            state.done++
            state.received += file.size
            onProgress(state)
        }
        if(origin) await PackInstall.writeManifest({ ...origin, dir: staging, signal })
    })
}
