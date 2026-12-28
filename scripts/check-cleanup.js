// Which game files Free up space deletes. Run with: node scripts/check-cleanup.js
const assert = require('assert')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const AdmZip = require('adm-zip')
const { HeliosServer } = require('helios-core/common')

const Cleanup = require('../app/assets/js/cleanup')
const CustomVersions = require('../app/assets/js/customversions')

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-cleanup-')))
const commonDir = path.join(tmp, 'common')
const instancesDir = path.join(tmp, 'instances')
const put = (file, data = 'x') => fs.outputFileSync(path.join(commonDir, file), typeof data === 'string' ? data : JSON.stringify(data))

const artifact = { size: 1, MD5: '', url: '' }
const official = (id, minecraftVersion, modules) => new HeliosServer({ id, minecraftVersion, address: 'localhost', modules }, commonDir, instancesDir)
const custom = (id, minecraft, type, version) => new HeliosServer(CustomVersions.toRawServer({ id, name: id, minecraft, java: 21, loader: { type, version } }), commonDir, instancesDir)

/** What Mojang lists for a release, with a library and an asset of its own and one it shares. */
function release(id){
    const hash = `${id.replaceAll('.', '')}aa`
    put(`versions/${id}/${id}.json`, {
        assetIndex: { id: `index-${id}` },
        logging: { client: { file: { id: `log-${id}.xml` } } },
        libraries: [
            { downloads: { artifact: { path: 'org/shared/1/shared-1.jar' } } },
            { downloads: { artifact: { path: `org/own/${id}/own-${id}.jar` }, classifiers: { osx: { path: `org/native/${id}/native-${id}-osx.jar` } } } }
        ]
    })
    put(`assets/indexes/index-${id}.json`, { objects: { 'a.ogg': { hash }, 'b.ogg': { hash: 'ffshared' } } })
    const files = [`versions/${id}/${id}.jar`, `libraries/org/own/${id}/own-${id}.jar`, `libraries/org/native/${id}/native-${id}-osx.jar`, `assets/objects/${hash.slice(0, 2)}/${hash}`, `assets/log_configs/log-${id}.xml`]
    for(const file of [...files, 'libraries/org/shared/1/shared-1.jar', 'assets/objects/ff/ffshared']) put(file)
    return [`versions/${id}/${id}.json`, `assets/indexes/index-${id}.json`, ...files]
}

async function main(){
    const [, old] = [release('1.20.1'), release('1.21.4'), release('1.21.1')]

    // An official version with a loader, a mod inside a mod, and a mod that an update has replaced.
    const main = official('Main', '1.20.1', [
        { id: 'net.fabricmc:fabric-loader:0.16.0', name: 'Fabric', type: 'Fabric', artifact, subModules: [{ id: '1.20.1-fabric', name: 'manifest', type: 'VersionManifest', artifact }] },
        { id: 'mods:Outer:2.0', name: 'outer', type: 'FabricMod', artifact, subModules: [{ id: 'mods:inner:1.0', name: 'inner', type: 'FabricMod', required: { value: false }, artifact }] },
        { id: 'mods:forge:1.0', name: 'forge', type: 'ForgeMod', artifact }
    ])
    put('libraries/net/fabricmc/fabric-loader/0.16.0/fabric-loader-0.16.0.jar')
    put('versions/1.20.1-fabric/1.20.1-fabric.json', {})
    // Written with another capital letter than the list has. Windows and macOS take it for the same.
    put('mods/fabric/mods/outer/2.0/outer-2.0.jar')
    put('mods/fabric/mods/inner/1.0/inner-1.0.jar')
    put('modstore/mods/forge/1.0/forge-1.0.jar')
    put('mods/fabric/mods/outer/1.0/outer-1.0.jar')

    // A loader update of the player.
    put('libraries/net/fabricmc/fabric-loader/0.17.0/fabric-loader-0.17.0.jar')
    fs.outputJsonSync(path.join(instancesDir, 'Main', 'fabric-loader.json'), { libraries: [{ path: 'net/fabricmc/fabric-loader/0.17.0/fabric-loader-0.17.0.jar' }] })

    // NeoForge finds some of its files by itself, and only its installer lists them.
    const neo = custom('custom-1.21.1-a', '1.21.1', 'neoforge', '21.1.9')
    put('versions/neoforge-21.1.9/neoforge-21.1.9.json', { libraries: [{ name: 'net.neo:listed:1', downloads: { artifact: { path: 'net/neo/listed/1/listed-1.jar' } } }] })
    put('versions/neoforge-21.1.9/installed', '')
    for(const name of ['listed', 'tool', 'hidden']) put(`libraries/net/neo/${name}/1/${name}-1.jar`)
    const zip = new AdmZip()
    zip.addFile('install_profile.json', Buffer.from(JSON.stringify({ libraries: [{ name: 'net.neo:tool:1' }], data: { PATCHED: { client: '[net.neo:hidden:1:client@jar]' }, SHA: { client: '\'abc\'' } } })))
    const installer = path.join(commonDir, 'installers', 'neoforge-21.1.9-installer.jar')
    fs.ensureDirSync(path.dirname(installer))
    zip.writeZip(installer)

    // Never the cleanup's business.
    put('installers/forge-1.21.4-54.0.0-installer.jar')
    put('assets/skins/ab/abc')
    put('launcher_profiles.json')
    fs.outputFileSync(path.join(instancesDir, 'custom-gone', 'saves', 'World', 'level.dat'), 'x')

    const servers = [main, neo]
    const find = (change = {}) => Cleanup.find({ commonDir, instancesDir, servers, ...change })
    const names = files => files.map(({ file }) => path.relative(commonDir, file).replaceAll(path.sep, '/')).sort()
    const unneeded = [...old, 'mods/fabric/mods/outer/1.0/outer-1.0.jar'].sort()
    assert.deepStrictEqual(names(await find()), unneeded, 'only what no version needs')

    // An offline start takes a mod out of the list in memory.
    main.modules = main.modules.slice(0, 1)
    assert.deepStrictEqual(names(await find()), unneeded, 'a mod left out of an offline start is still needed')

    await assert.rejects(find({ servers: [neo] }), { code: 'noVersions' }, 'without the official list nothing is unneeded')
    await assert.rejects(find({ servers: [] }), { code: 'noVersions' })

    // Whatever cannot be read may name any file.
    for(const file of ['versions/1.21.1/1.21.1.json', 'assets/indexes/index-1.20.1.json', 'installers/neoforge-21.1.9-installer.jar', 'versions/neoforge-21.1.9/neoforge-21.1.9.json']){
        const kept = fs.readFileSync(path.join(commonDir, file))
        put(file, 'broken')
        await assert.rejects(find(), `${file} is broken`)
        fs.writeFileSync(path.join(commonDir, file), kept)
    }

    // Folders that lead to another launcher's.
    const other = path.join(tmp, 'other')
    fs.outputFileSync(path.join(other, 'zz', 'zzother'), 'x')
    fs.symlinkSync(path.join(other, 'zz'), path.join(commonDir, 'assets', 'objects', 'zz'), 'junction')
    assert.deepStrictEqual(names(await find()), unneeded, 'a linked folder is left alone')
    fs.moveSync(path.join(commonDir, 'mods'), path.join(tmp, 'linked'))
    fs.symlinkSync(path.join(tmp, 'linked'), path.join(commonDir, 'mods'), 'junction')
    assert.deepStrictEqual(names(await find()), [...old].sort(), 'and so is a whole linked one')
    fs.unlinkSync(path.join(commonDir, 'mods'))
    fs.moveSync(path.join(tmp, 'linked'), path.join(commonDir, 'mods'))

    const all = () => fs.readdirSync(tmp, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name))
    const before = all()
    const files = await find()
    const size = files.reduce((sum, file) => sum + file.size, 0)
    // One that is gone already does not stop the others.
    const gone = { file: path.join(commonDir, 'libraries', 'gone', 'gone.jar'), size: 5 }
    assert.deepStrictEqual(await Cleanup.remove(commonDir, [gone, ...files]), { freed: size, failed: 1 })
    assert.deepStrictEqual(all().sort(), before.filter(file => !files.some(other => other.file === file)).sort(), 'nothing else is deleted')
    for(const [dir, there] of [['versions/1.21.4', false], ['libraries/org/own/1.21.4', false], ['mods/fabric/mods/outer/1.0', false], ['mods/fabric/mods/outer/2.0', true], ['libraries', true]]){
        assert.strictEqual(fs.existsSync(path.join(commonDir, dir)), there, dir)
    }
    assert.deepStrictEqual(await find(), [], 'a second run finds nothing')

    // Nothing is downloaded yet.
    assert.deepStrictEqual(await find({ commonDir: path.join(tmp, 'none') }), [])
}

main().then(() => console.log('Cleanup checks passed.')).catch(err => {
    console.error(err)
    process.exitCode = 1
}).finally(() => fs.removeSync(tmp))
