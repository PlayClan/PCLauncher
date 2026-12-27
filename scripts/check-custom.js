// The player's own versions beside the distribution's. Run with: node scripts/check-custom.js
const assert = require('assert')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const Module = require('module')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-custom-'))
process.env.HOME = process.env.APPDATA = tmp
const load = Module._load
Module._load = function(request, ...rest){
    if(request === '@electron/remote') return { app: { getPath: () => tmp } }
    if(request === 'electron') return { ipcRenderer: {}, shell: {}, webUtils: {} }
    return load.call(this, request, ...rest)
}

const CustomVersions = require('../app/assets/js/customversions')
const ConfigManager = require('../app/assets/js/configmanager')
const DropinModUtil = require('../app/assets/js/dropinmodutil')
const { DistroAPI } = require('../app/assets/js/distromanager')

async function main(){
    // What may be offered.
    const manifest = { versions: ['26.4.1', '1.19', '1.18.2', '1.8', '1.7.10', '1.7.9', '1.6.4'].map(id => ({ id, type: 'release' })).concat({ id: '25w14craftmine', type: 'snapshot' }) }
    assert.deepStrictEqual(CustomVersions.playableReleases(manifest, 'win32', 'x64'), ['26.4.1', '1.19', '1.18.2', '1.8', '1.7.10'])
    assert.deepStrictEqual(CustomVersions.playableReleases(manifest, 'darwin', 'arm64'), ['26.4.1', '1.19'])

    for(const [versionJson, java] of [[{ javaVersion: { majorVersion: 25 } }, 25], [{ javaVersion: { majorVersion: 16 } }, 17], [{}, 8]]){
        assert.strictEqual(CustomVersions.javaMajor(versionJson), java)
    }

    // Names reach innerHTML, and ids reach the file system.
    assert.strictEqual(CustomVersions.cleanName(' <img src=x onerror="a()"> '), 'img src=x onerror=a()')
    const record = CustomVersions.newRecord('1.12.2', '', 8)
    assert.strictEqual(record.name, '1.12.2')
    assert.ok(CustomVersions.isValid(record))
    for(const bad of [{ id: '../x' }, { id: 'custom-../..' + path.sep }, { minecraft: '1.21/..' }, { java: '8' }, { loader: { type: 'other' } }]){
        assert.ok(!CustomVersions.isValid({ ...record, ...bad }), JSON.stringify(bad))
    }

    // Only the releases with the Log4Shell hole get Mojang's log settings.
    const logged = id => CustomVersions.logArgument({ id, logging: { client: { file: { id: '../../client-1.12.xml' } } } }, '/common')
    assert.strictEqual(logged('1.18'), `-Dlog4j.configurationFile=${path.join('/common', 'assets', 'log_configs', 'client-1.12.xml')}`)
    assert.ok(logged('1.7.10'))
    assert.strictEqual(logged('1.18.1'), null)
    assert.strictEqual(logged('26.4.1'), null)

    // Listed after the distribution's versions, never written into its file.
    ConfigManager.load()
    ConfigManager.addCustomVersion(record)
    ConfigManager.addCustomVersion({ id: '../x' })
    const distroFile = path.join(tmp, 'distribution_dev.json')
    const distribution = { version: '1.0.0', servers: [{ id: 'Official-1.21.4', name: 'Official', minecraftVersion: '1.21.4', address: 'localhost', mainServer: true, discord: { shortId: 'Official' }, modules: [] }] }
    fs.writeJsonSync(distroFile, distribution)
    DistroAPI.commonDir = path.join(tmp, 'common')
    DistroAPI.instanceDir = path.join(tmp, 'instances')
    DistroAPI.toggleDevMode(true)
    const listed = () => distro.servers.map(serv => serv.rawServer.id)
    const distro = await DistroAPI.getDistribution()
    assert.deepStrictEqual(listed(), ['Official-1.21.4', record.id])
    const custom = distro.getServerById(record.id)
    assert.strictEqual(custom.effectiveJavaOptions.suggestedMajor, 8)
    assert.strictEqual(custom.effectiveJavaOptions.supported, '8.x')
    assert.strictEqual(custom.rawServer.discord.shortId, '1.12.2')
    assert.strictEqual(distro.getMainServer().rawServer.id, 'Official-1.21.4')
    assert.strictEqual(distro.rawDistribution.servers.length, 1)
    assert.strictEqual(await DistroAPI.getDistribution(), distro)

    ConfigManager.renameCustomVersion(record.id, '<Survival>')
    assert.strictEqual(ConfigManager.getCustomVersions()[0].name, 'Survival')
    ConfigManager.removeCustomVersion(record.id)
    DistroAPI.listCustomVersions()
    assert.deepStrictEqual(listed(), ['Official-1.21.4'])
    assert.deepStrictEqual(fs.readJsonSync(distroFile), distribution)

    // The automatic offer to bring data over never takes it from the player's own version.
    const instances = path.join(tmp, 'instances')
    fs.outputFileSync(path.join(instances, record.id, 'logs', 'latest.log'), 'played')
    assert.strictEqual(DropinModUtil.findVersionToBringFrom(instances, 'Official-1.21.4', '1.21.4'), null)
    assert.strictEqual(DropinModUtil.hasPlayed(instances), false)

    console.log('check-custom passed')
}

main().finally(() => fs.removeSync(tmp)).catch(err => {
    console.error(err)
    process.exit(1)
})
