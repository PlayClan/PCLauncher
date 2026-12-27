// Self check of the modpack reader, without the network: node scripts/check-mrpack.js
const assert = require('assert')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const AdmZip = require('adm-zip')

const { read } = require('../app/assets/js/mrpack')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-mrpack-'))
const sha512 = 'aB'.repeat(64)
const mod = (change = {}) => ({ path: 'mods/a.jar', hashes: { sha1: '', sha512 }, downloads: ['https://cdn.modrinth.com/data/a/a.jar'], fileSize: 5, ...change })
const index = (change = {}) => ({ formatVersion: 1, game: 'minecraft', versionId: '1.0', name: 'Pack', files: [mod()], dependencies: { minecraft: '1.21.4', 'fabric-loader': '0.16.9' }, ...change })

/** Writes a pack. Bad names are patched in after, since the zip writer cleans them. */
function pack(content, entries = {}){
    const zip = new AdmZip()
    if(content !== undefined) zip.addFile('modrinth.index.json', Buffer.from(typeof content === 'string' ? content : JSON.stringify(content)))
    const names = Object.keys(entries)
    names.forEach((name, i) => zip.addFile(`${i}`.padEnd(Buffer.byteLength(name), '#'), Buffer.from(entries[name])))
    let bytes = zip.toBuffer().toString('latin1')
    names.forEach((name, i) => bytes = bytes.replaceAll(`${i}`.padEnd(Buffer.byteLength(name), '#'), Buffer.from(name).toString('latin1')))
    const file = path.join(tmp, 'pack.mrpack')
    fs.writeFileSync(file, bytes, 'latin1')
    return file
}

const refuses = (code, content, entries) => assert.rejects(read(pack(content, entries)), { code }, JSON.stringify([content, entries])?.slice(0, 300))

async function main(){
    const full = await read(pack(index({
        name: '<img src=x>Pack',
        files: [
            mod({ hashes: { sha512: 'f'.repeat(128) } }),
            // The later of two files with one path is the one.
            mod({ downloads: ['http://cdn.modrinth.com/a', 'https://evil.example/a', 'https://github.com/a/a.jar'] }),
            mod({ path: 'shaderpacks/b.zip', env: { client: 'optional', server: 'unsupported' }, fileSize: -1 }),
            mod({ path: 'mods/server.jar', env: { client: 'unsupported', server: 'required' }, downloads: [] })
        ]
    }), {
        'client-overrides/options.txt': 'client', 'overrides/options.txt': 'both', 'overrides/config/é §a.toml': 'x',
        'server-overrides/server.properties': 's', 'overrides/empty/': '', '../outside.txt': 'never used'
    }))
    assert.deepStrictEqual(full, {
        name: 'img src=xPack', version: '1.0', minecraft: '1.21.4', loader: { type: 'fabric', version: '0.16.9' },
        files: [
            { path: 'mods/a.jar', urls: ['https://github.com/a/a.jar'], sha512: sha512.toLowerCase(), size: 5, optional: false },
            { path: 'shaderpacks/b.zip', urls: ['https://cdn.modrinth.com/data/a/a.jar'], sha512: sha512.toLowerCase(), size: 0, optional: true }
        ],
        overrides: [
            { path: 'options.txt', entry: 'client-overrides/options.txt', size: 6 },
            { path: 'config/é §a.toml', entry: 'overrides/config/é §a.toml', size: 1 }
        ]
    })
    assert.deepStrictEqual((await read(pack(index({ dependencies: { minecraft: '26.2' } })))).loader, { type: 'vanilla' })

    // Nothing may reach outside the game folder, by either way in.
    for(const bad of ['../a.jar', 'mods/../../a.jar', '/etc/a', 'C:/a', 'C:a', '..\\a.jar', 'mods\\a.jar', 'mods/.. /../a', '', 'mods/', './../a', 'a\u0000.jar', 7, null]){
        await refuses('unsafePath', index({ files: [mod({ path: bad })] }))
    }
    for(const bad of ['../a.txt', 'config/../../../a.txt', '/a.txt', 'C:/a.txt', '..\\a.txt', '.. /a.txt']){
        await refuses('unsafePath', index(), { [`overrides/${bad}`]: 'x' })
        await refuses('unsafePath', index(), { [`client-overrides/${bad}`]: 'x' })
    }

    for(const bad of ['http://cdn.modrinth.com/a', 'https://cdn.modrinth.com.evil.example/a', 'https://cdn.modrinth.com@evil.example/a', 'https://cdn.modrinth.com:8443/a', 'file:///etc/passwd', 'no address']){
        await refuses('badSource', index({ files: [mod({ downloads: [bad] })] }))
    }

    for(const dependencies of [
        { minecraft: '1.21.4', 'other-loader': '1' }, { minecraft: '1.21.4', 'fabric-loader': '1', forge: '1' }, { minecraft: '1.21.4', constructor: '1' },
        { minecraft: '25w14a' }, { minecraft: '../1.21' }, {}, { minecraft: '1.21.4', 'fabric-loader': '../1' }, { minecraft: '1.21.4', forge: null }, { minecraft: '1.21.4', 'fabric-loader': '..' },
        { minecraft: '1.20.1', neoforge: '47.1.79' }, { minecraft: '1.21.4', forge: 47 }, { minecraft: ['1.21.4'] }, { minecraft: '1.21.4', forge: ['47.1.0'] }
    ]) await refuses('unsupported', index({ dependencies }))
    await refuses('unsupported', index({ formatVersion: 2 }))
    await refuses('unsupported', index({ game: 'other' }))

    for(const bad of [undefined, 'not json', 'null']) await refuses('notPack', bad)
    await refuses('notPack', index({ files: undefined }))
    await refuses('notPack', index({ files: [null] }))
    await refuses('notPack', index({ files: [mod({ hashes: { sha1: 'only' } })] }))
    await refuses('notPack', index({ files: [mod({ downloads: undefined })] }))
    await refuses('notPack', index({ dependencies: undefined }))
    await refuses('notPack', `"${' '.repeat(17 * 1024 * 1024)}"`)

    const whole = fs.readFileSync(pack(index()))
    const broken = path.join(tmp, 'broken.mrpack')
    for(const bytes of [whole.subarray(0, whole.length / 2), Buffer.from('text'), Buffer.alloc(0)]){
        fs.writeFileSync(broken, bytes)
        await assert.rejects(read(broken), { code: 'notPack' })
    }
    assert.deepStrictEqual(fs.readdirSync(tmp).sort(), ['broken.mrpack', 'pack.mrpack'])
    console.log('check-mrpack passed')
}

main().finally(() => fs.removeSync(tmp)).catch(err => {
    console.error(err)
    process.exit(1)
})
