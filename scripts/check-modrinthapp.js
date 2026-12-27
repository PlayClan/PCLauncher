// Self check of the import from the Modrinth App, without the app or the network: node scripts/check-modrinthapp.js
const assert = require('assert')
const crypto = require('crypto')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const Module = require('module')
const { DatabaseSync } = require('node:sqlite')
const AdmZip = require('adm-zip')

const load = Module._load
Module._load = function(request, ...rest){
    return request === 'electron' ? {} : load.call(this, request, ...rest)
}

const app = require('../app/assets/js/modrinthapp')
const { read } = require('../app/assets/js/mrpack')
const { update } = require('../app/assets/js/packinstall')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-modrinthapp-'))
const sha512 = text => crypto.createHash('sha512').update(text).digest('hex')

/** A folder of the app, with only the columns that are read. */
function makeApp(name, tables, customDir = null){
    const dir = path.join(tmp, name)
    fs.ensureDirSync(dir)
    const db = new DatabaseSync(path.join(dir, 'app.db'))
    db.exec('PRAGMA journal_mode = WAL; CREATE TABLE processes (pid INTEGER);' + `CREATE TABLE settings (custom_dir TEXT, extra_launch_args JSONB, custom_env_vars JSONB, mc_memory_max INTEGER,
        mc_force_fullscreen INTEGER, mc_game_resolution_x INTEGER, mc_game_resolution_y INTEGER, hook_pre_launch TEXT, hook_wrapper TEXT, hook_post_exit TEXT);` + tables)
    db.prepare('INSERT INTO settings VALUES (?, jsonb(\'[]\'), jsonb(\'[["APP", "1"]]\'), 2048, 0, 854, 480, NULL, NULL, NULL)').run(customDir)
    return { dir, db, put: (file, text = file) => fs.outputFileSync(path.join(customDir ?? dir, 'profiles', file), text) }
}

function addInstance(db, { path: folder, stage = 'installed', minecraft = '1.21.4', loader = 'fabric', version = '0.16.9', played = 0, kind = 'unmanaged', project = null, packVersion = null }){
    db.prepare('INSERT INTO instances VALUES (?, ?, ?, ?, ?, ?)').run(folder, folder, `${folder} set`, stage, `The ${folder}`, played)
    db.prepare('INSERT INTO instance_content_sets VALUES (?, ?, ?, ?)').run(`${folder} set`, minecraft, loader, version)
    db.prepare('INSERT INTO instance_links VALUES (?, ?, ?, ?)').run(folder, kind, project, packVersion)
}

async function main(){
    const shared = path.join(tmp, 'elsewhere')
    const { dir, db, put } = makeApp('new', `
        CREATE TABLE instances (id TEXT, path TEXT, applied_content_set_id TEXT, install_stage TEXT, name TEXT, last_played INTEGER);
        CREATE TABLE instance_content_sets (id TEXT, game_version TEXT, loader TEXT, loader_version TEXT);
        CREATE TABLE instance_links (instance_id TEXT, link_kind TEXT, modrinth_project_id TEXT, modrinth_version_id TEXT);
        CREATE TABLE instance_launch_overrides (instance_id TEXT, overrides JSONB);`, shared)
    addInstance(db, { path: 'Own', played: 5 })
    addInstance(db, { path: 'Pack', played: 9, kind: 'modrinth_modpack', project: 'PROJ', packVersion: 'VER' })
    addInstance(db, { path: 'From file', kind: 'imported_modpack', loader: 'vanilla', version: null })
    addInstance(db, { path: 'Snapshot', minecraft: '25w14a' })
    addInstance(db, { path: 'Old NeoForge', minecraft: '1.20.1', loader: 'neoforge', version: '47.1.106' })
    addInstance(db, { path: 'Arriving', stage: 'pack_installing' })
    addInstance(db, { path: 'Gone' })
    for(const outside of ['../outside', '..']) addInstance(db, { path: outside })
    for(const name of ['Own', 'Pack', 'From file', 'Snapshot', 'Old NeoForge', 'Arriving', '../outside']) put(`${name}/options.txt`, name)

    const override = (id, value) => db.prepare('INSERT INTO instance_launch_overrides VALUES (?, jsonb(?))').run(id, JSON.stringify(value))
    override('Own', { hooks: { pre_launch: null, wrapper: null, post_exit: null } })
    override('Pack', {
        java_path: '/java', extra_launch_args: ['-Xmx3g', '-Xms1G', '-XX:+UseZGC'], custom_env_vars: [['A', 'b=c'], ['BAD=', 'x']], memory: { maximum: 8192 },
        game_resolution: [1920, 1080], hooks: { post_exit: 'rm x' }
    })

    // The app is open: what it wrote last is not in the main file yet.
    const found = app.listInstances(dir)
    assert.deepStrictEqual(found.map(({ name, loader, fromPack }) => [name, loader?.type ?? null, fromPack]), [
        ['The Pack', 'fabric', true], ['The Own', 'fabric', false], ['The From file', 'vanilla', true], ['The Old NeoForge', null, false], ['The Snapshot', null, false]
    ])
    const [pack, own] = found
    // Only what the player set. Java uses the last memory it is given, and that is in the options here.
    assert.deepStrictEqual(own.launch, { env: { APP: '1' } })
    assert.deepStrictEqual(pack.launch, { memory: 3072, java: '/java', args: ['-XX:+UseZGC'], env: { A: 'b=c' }, width: 1920, height: 1080, hooks: true })
    assert.deepStrictEqual([pack.project, pack.packVersion, pack.loader, pack.minecraft], ['PROJ', 'VER', { type: 'fabric', version: '0.16.9' }, '1.21.4'])
    assert.deepStrictEqual([own.project, own.dir], [undefined, path.join(shared, 'profiles', 'Own')])

    assert.strictEqual(app.isPlaying(dir), false)
    db.prepare('INSERT INTO processes VALUES (?)').run(process.pid)
    assert.strictEqual(app.isPlaying(dir), true)

    // The app shares some files between instances with links. Broken ones, and circles, must not stop the import.
    put('Own/mods/a.jar')
    put('Own/mods/b.jar.disabled')
    put('Own/saves/World/level.dat')
    put('Own/saves/World/logs/kept.txt')
    for(const name of ['logs/latest.log', 'fabric-loader.json', '.running-1']) put(`Own/${name}`)
    fs.outputFileSync(path.join(shared, 'synced', 'servers.dat'), 'servers')
    fs.outputFileSync(path.join(shared, 'synced', 'shots', 'a.png'), 'shot')
    const link = (to, name) => fs.symlinkSync(path.join(shared, to), path.join(own.dir, name))
    link('synced/servers.dat', 'servers.dat')
    link('synced/shots', 'screenshots')
    link('synced/nothing', 'hotbar.nbt')
    link('profiles/Own', 'circle')
    const held = await app.inspect(own)
    assert.deepStrictEqual([held.mods, held.worlds], [2, 1])
    const instancesDir = path.join(tmp, 'instances')
    const copy = (instance, id, options = {}) => app.copy({ instance, instancesDir, id, signal: new AbortController().signal, ...options })
    const states = []
    await copy(own, 'custom-own', { onProgress: ({ done, received }) => states.push([done, received]) })
    const mine = path.join(instancesDir, 'custom-own')
    assert.deepStrictEqual(fs.readdirSync(mine).sort(), ['mods', 'options.txt', 'saves', 'screenshots', 'servers.dat'])
    assert(fs.existsSync(path.join(mine, 'saves', 'World', 'logs', 'kept.txt')))
    assert.deepStrictEqual(states.at(-1), [held.files.length, held.size])
    // What is a link there is a file of its own here.
    fs.writeFileSync(path.join(mine, 'servers.dat'), 'changed')
    assert.strictEqual(fs.readFileSync(path.join(shared, 'synced', 'servers.dat'), 'utf8'), 'servers')
    assert(fs.existsSync(path.join(own.dir, 'mods', 'a.jar')))

    // An imported modpack can be updated: its own files are replaced, the player's stay.
    const file = path.join(tmp, 'pack.mrpack')
    const makePack = (mods, config) => {
        const zip = new AdmZip()
        zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify({ formatVersion: 1, game: 'minecraft', versionId: '1', name: 'P', dependencies: { minecraft: '1.21.4' },
            files: mods.map(name => ({ path: name, hashes: { sha512: sha512(name) }, downloads: [`https://cdn.modrinth.com/data/${name}`], fileSize: 5 })) })))
        zip.addFile('overrides/config/p.txt', Buffer.from(config))
        fs.writeFileSync(file, zip.toBuffer())
        return read(file)
    }
    for(const name of ['mods/old.jar', 'mods/mine.jar', 'saves/World/level.dat']) put(`Pack/${name}`, name)
    put('Pack/config/p.txt', 'first')
    await copy(pack, 'custom-pack', { origin: { file, pack: await makePack(['mods/old.jar'], 'first') } })
    const packed = path.join(instancesDir, 'custom-pack')
    const next = await makePack([], 'second')
    await update({ file, pack: next, instancesDir, id: 'custom-pack', projects: new Map(), userAgent: 'check', signal: new AbortController().signal })
    assert.deepStrictEqual(fs.readdirSync(path.join(packed, 'mods')), ['mine.jar'])
    assert.strictEqual(fs.readFileSync(path.join(packed, 'config', 'p.txt'), 'utf8'), 'second')
    assert.deepStrictEqual(fs.readdirSync(packed).sort(), ['config', 'modpack.json', 'mods', 'options.txt', 'saves'])

    // Stopped or failed, nothing is left.
    const stop = new AbortController()
    await assert.rejects(copy(own, 'custom-no', { signal: stop.signal, onProgress: () => stop.abort() }), { name: 'AbortError' })
    await assert.rejects(copy({ ...own, dir: path.join(tmp, 'missing') }, 'custom-no'))
    assert.deepStrictEqual(fs.readdirSync(instancesDir).sort(), ['custom-own', 'custom-pack'])
    db.close()

    // Before mid 2026.
    const old = makeApp('old', `CREATE TABLE profiles (path TEXT, name TEXT, install_stage TEXT, game_version TEXT, mod_loader TEXT, mod_loader_version TEXT,
        linked_project_id TEXT, linked_version_id TEXT, last_played INTEGER, override_java_path TEXT, override_extra_launch_args JSONB, override_custom_env_vars JSONB,
        override_mc_memory_max INTEGER, override_mc_force_fullscreen INTEGER, override_mc_game_resolution_x INTEGER, override_mc_game_resolution_y INTEGER,
        override_hook_pre_launch TEXT, override_hook_wrapper TEXT, override_hook_post_exit TEXT);
        INSERT INTO profiles VALUES
            ('A', 'A pack', 'installed', '1.21.4', 'quilt', '0.29.1', 'PROJ', 'VER', 2, NULL, jsonb('["-Da=b"]'), jsonb('[]'), 6000, 1, 800, 600, NULL, NULL, NULL),
            ('B', 'Server', 'installed', '1.20.1', 'forge', '47.3.0', 'PROJ', '', 1, NULL, jsonb('[]'), jsonb('[]'), NULL, NULL, NULL, NULL, NULL, 'x', NULL)`)
    old.put('A/options.txt')
    old.put('B/options.txt')
    assert.deepStrictEqual(app.listInstances(old.dir).map(({ name, loader, project, fromPack }) => [name, loader, project, fromPack]), [
        ['A pack', { type: 'quilt', version: '0.29.1' }, 'PROJ', true], ['Server', { type: 'forge', version: '47.3.0' }, undefined, false]
    ])
    assert.deepStrictEqual(app.listInstances(old.dir).map(({ launch }) => launch), [
        { memory: 6000, args: ['-Da=b'], env: { APP: '1' }, fullscreen: true }, { env: { APP: '1' }, hooks: true }
    ])
    // Settings this launcher cannot read do not stop the import.
    old.db.exec('ALTER TABLE settings DROP COLUMN hook_wrapper')
    console.warn = () => {}
    assert.deepStrictEqual(app.listInstances(old.dir).map(({ launch }) => launch), [{}, {}])
    old.db.close()

    fs.outputFileSync(path.join(tmp, 'home', '.local', 'share', 'ModrinthApp', 'app.db'), '')
    assert.strictEqual(app.findDir('linux', {}, path.join(tmp, 'home')), path.join(tmp, 'home', '.local', 'share', 'ModrinthApp'))
    assert.strictEqual(app.findDir('win32', { APPDATA: tmp }, tmp), null)
    console.log('Modrinth App checks passed.')
}

process.exitCode = 1
main().then(() => process.exitCode = 0).finally(() => fs.removeSync(tmp))
