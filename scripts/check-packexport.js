// Self check of saving a version as a modpack, without the network: node scripts/check-packexport.js
const assert = require('assert')
const crypto = require('crypto')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const { Readable } = require('stream')

const { read } = require('../app/assets/js/mrpack')
const { write } = require('../app/assets/js/packexport')
const { install } = require('../app/assets/js/packinstall')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-packexport-'))
const dir = path.join(tmp, 'mine')
const to = path.join(tmp, 'My pack.mrpack')
const hash = (type, text) => crypto.createHash(type).update(text).digest('hex')
const put = (name, text = name) => fs.outputFileSync(path.join(dir, name), text)
const urlOf = name => `https://cdn.modrinth.com/data/AAAA/versions/BBBB/${encodeURIComponent(name)}`

// What Modrinth knows, by content.
const online = new Map(['sodium', 'off mod', 'shader', 'elsewhere', 'other bytes'].map(text => [hash('sha1', text), text]))
const lookup = async sha1s => Object.fromEntries(sha1s.filter(sha1 => online.has(sha1)).map(sha1 => {
    const text = online.get(sha1)
    return [sha1, { files: [{ hashes: { sha1, sha512: hash('sha512', text === 'other bytes' ? 'x' : text) }, url: text === 'elsewhere' ? 'https://evil.example/a.jar' : urlOf(text) }] }]
}))
const options = { dir, name: 'My <b>pack', version: '2026-12-27', minecraft: '1.21.4', loader: { type: 'fabric', version: '0.16.9' }, settings: false, lookup, to }

function tree(base, folder = ''){
    return fs.readdirSync(path.join(base, folder), { withFileTypes: true }).flatMap(entry => {
        const name = path.posix.join(folder, entry.name)
        return entry.isDirectory() ? tree(base, name) : [[name, fs.readFileSync(path.join(base, name), 'utf8')]]
    }).sort(([a], [b]) => a < b ? -1 : 1)
}

async function main(){
    put('mods/sodium.jar', 'sodium')
    put('mods/off.jar.disabled', 'off mod')
    put('mods/own é.jar')
    put('mods/own-off.jar.disabled')
    put('mods/twice.jar', 'sodium')
    put('mods/twice.jar.disabled', 'off mod')
    put('mods/elsewhere.jar', 'elsewhere')
    put('mods/other.jar', 'other bytes')
    put('shaderpacks/s.zip', 'shader')
    put('shaderpacks/s.zip.txt', 'shader settings')
    put('resourcepacks/Folder/pack.mcmeta')
    put('config/deep/a.toml')
    put('kubejs/from-pack.js')
    const shared = tree(dir)
    // None of this is the friend's business.
    for(const name of ['saves/World/level.dat', 'screenshots/a.png', 'logs/latest.log', 'backups/a/level.dat', 'servers.dat', 'config/.secret', 'mods/.cache/x.jar', 'notes.txt', '.started-with.json']) put(name)
    put('options.txt', 'version:1\nlastServer:my.secret.server\nkey_key.jump:key.keyboard.space\n')
    fs.writeFileSync(path.join(tmp, 'outside.txt'), 'outside')
    fs.symlinkSync(path.join(tmp, 'outside.txt'), path.join(dir, 'config', 'link.txt'))
    fs.writeJsonSync(path.join(dir, 'modpack.json'), { files: Object.fromEntries(['kubejs/from-pack.js', 'servers.dat', 'saves/World/level.dat', 'options.txt', 'gone.txt', '../outside.txt'].map(name => [name, { sha512: '' }])) })

    const result = await write(options)
    assert.deepStrictEqual({ ...result, size: 0 }, { linked: 4, inside: 4, skipped: [], size: 0 })
    assert.strictEqual(result.size, fs.statSync(to).size)
    const pack = await read(to)
    assert.deepStrictEqual([pack.name, pack.version, pack.minecraft, pack.loader], ['My bpack', '2026-12-27', '1.21.4', { type: 'fabric', version: '0.16.9' }])
    assert.deepStrictEqual(pack.files.map(file => [file.path, file.optional]), [['mods/off.jar', true], ['mods/sodium.jar', false], ['mods/twice.jar', false], ['shaderpacks/s.zip', false]])

    // A friend who installs it ends up with the same files.
    const instancesDir = path.join(tmp, 'friend')
    const request = async url => Object.assign(Readable.from([Buffer.from([...online.values()].find(text => urlOf(text) === url))]), { statusCode: 200, headers: {} })
    await install({ file: to, pack, instancesDir, id: 'custom-a', userAgent: 'check', signal: new AbortController().signal, request })
    assert.deepStrictEqual(tree(path.join(instancesDir, 'custom-a')).filter(([name]) => name !== 'modpack.json'), shared.filter(([name]) => name !== 'mods/twice.jar.disabled'))

    // The settings go along when asked for, without the last server.
    await write({ ...options, settings: true })
    const withSettings = await read(to)
    assert(withSettings.overrides.some(entry => entry.path === 'options.txt'))
    assert(!new (require('adm-zip'))(to).readAsText('overrides/options.txt').includes('secret'))
    assert.strictEqual(new (require('adm-zip'))(to).readAsText('overrides/options.txt'), 'version:1\nkey_key.jump:key.keyboard.space\n')

    // Each loader comes back as it was.
    for(const [minecraft, loader, back = loader.version] of [
        ['26.2', { type: 'vanilla' }], ['1.21.4', { type: 'quilt', version: '0.29.1' }], ['1.21.1', { type: 'neoforge', version: '21.1.77' }],
        ['1.20.1', { type: 'forge', version: '47.3.0' }], ['1.7.10', { type: 'forge', version: '10.13.4.1614-1.7.10' }, '10.13.4.1614']
    ]){
        await write({ ...options, minecraft, loader })
        assert.deepStrictEqual((await read(to)).loader, { type: loader.type, ...(back && { version: back }) })
    }

    // A version that was never started has no folder yet.
    assert.strictEqual((await write({ ...options, dir: path.join(tmp, 'none') })).linked, 0)

    // When it fails, an older file stays as it was and nothing is left beside it.
    const before = fs.readFileSync(to)
    await assert.rejects(write({ ...options, lookup: async () => { throw Object.assign(new Error('offline'), { code: 'offline' }) } }), { code: 'offline' })
    await assert.rejects(write({ ...options, minecraft: 'nonsense' }), { code: 'unsupported' })
    fs.truncateSync(path.join(dir, 'config', 'deep', 'a.toml'), 513 * 1024 * 1024)
    await assert.rejects(write(options), { code: 'tooLarge' })
    assert(fs.readFileSync(to).equals(before))
    fs.removeSync(path.join(dir, 'config', 'deep'))

    // Windows cannot store these names, and the reader refuses a pack with one.
    if(process.platform !== 'win32'){
        put('config/a:b.txt')
        assert.deepStrictEqual((await write(options)).skipped, ['config/a:b.txt'])
    }
    assert.deepStrictEqual(fs.readdirSync(tmp).filter(name => name.includes('partial')), [])
    console.log('Pack export checks passed.')
}

process.exitCode = 1
main().then(() => process.exitCode = 0).finally(() => fs.removeSync(tmp))
