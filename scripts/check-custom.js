// The player's own versions beside the distribution's. Run with: node scripts/check-custom.js
const assert = require('assert')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const Module = require('module')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-custom-'))
process.env.HOME = process.env.APPDATA = tmp
const load = Module._load
// The Java installs javaruntime.js is told about.
const jvms = {}
const fakeJava = {
    getValidatableJavaPaths: async () => Object.keys(jvms),
    resolveJvmSettings: async roots => Object.fromEntries(roots.filter(root => jvms[root]).map(root => [root, jvms[root]]))
}
Module._load = function(request, ...rest){
    if(request === '@electron/remote') return { app: { getPath: () => tmp } }
    if(request === 'helios-core/java') return { ...load.call(this, request, ...rest), ...fakeJava }
    if(request === 'electron') return { ipcRenderer: {}, shell: {}, webUtils: {} }
    return load.call(this, request, ...rest)
}

const CustomVersions = require('../app/assets/js/customversions')
const FabricLoader = require('../app/assets/js/fabricloader')
const InstallerLoader = require('../app/assets/js/installerloader')
const LangLoader = require('../app/assets/js/langloader')
const ConfigManager = require('../app/assets/js/configmanager')
const DropinModUtil = require('../app/assets/js/dropinmodutil')
const JavaRuntime = require('../app/assets/js/javaruntime')
const { DistroAPI } = require('../app/assets/js/distromanager')

// Quilt comes from two hosts, carries no checksums and lists its versions in no order.
async function loaders(){
    const sha1 = data => require('crypto').createHash('sha1').update(data).digest('hex')
    const quiltMaven = 'https://maven.quiltmc.org/repository/release/'
    const jars = {
        [`${quiltMaven}org/quiltmc/quilt-loader/0.30.2/quilt-loader-0.30.2.jar`]: 'loader',
        'https://maven.fabricmc.net/org/ow2/asm/asm/9.6/asm-9.6.jar': 'asm'
    }
    const libraries = [
        { name: 'org.ow2.asm:asm:9.6', url: 'https://maven.fabricmc.net/' },
        { name: 'org.quiltmc:quilt-loader:0.30.2', url: quiltMaven }
    ]
    const profile = { id: 'quilt-loader-0.30.2-26.2', mainClass: 'org.quiltmc.loader.impl.launch.knot.KnotClient', arguments: { game: [] }, libraries }
    // Fabric's list, and the loader that its mod library asks for.
    const entries = mixins => Object.entries(mixins).map(([version, mixin]) => ({ loader: { version }, launcherMeta: { libraries: { client: [], common: [{ name: `net.fabricmc:sponge-mixin:${mixin}+mixin.0.8.7` }] } } }))
    let needs = '>=0.18.4'
    const fabricSites = url => {
        if(url.host === 'meta.fabricmc.net') return JSON.stringify(entries({ '0.20.1': '0.17.5', '0.20.0': '0.17.5', '0.18.4': '0.17.0', '0.18.3': '0.16.5', '0.1.0.48': '0.7.11' }).map(e => ({ ...e, loader: { ...e.loader, stable: e.loader.version === '0.20.1' } })))
        if(url.pathname.endsWith('/fabric-api/maven-metadata.xml')) return '<versions><version>0.1.0+26.2</version><version>0.161.2+26.2</version><version>0.170.1+26.4.1</version></versions>'
        if(url.href === 'https://raw.githubusercontent.com/FabricMC/fabric-api/0.161.2%2B26.2/src/main/resources/fabric.mod.json') return needs && JSON.stringify({ depends: { fabricloader: needs } })
    }
    let asked = 0
    const client = (change = {}) => FabricLoader.createClient({ userAgent: 'test', type: 'quilt', request: async url => {
        asked++
        let body = null
        if(url.host === 'meta.quiltmc.org'){
            if(url.pathname.endsWith('/json')) body = JSON.stringify({ ...profile, ...change })
            else if(url.pathname.endsWith('/26.2')) body = JSON.stringify(entries({ '0.30.0-beta.2': '0.17.0', '0.30.0-beta.0': '0.16.5', '0.29.2': '0.16.3', '0.30.2': '0.17.4', '0.31.0-beta.1': '0.17.4' }))
        } else if(fabricSites(url)) body = fabricSites(url)
        else if(url.href.endsWith('.sha1')) body = sha1(jars[url.href.slice(0, -5)] ?? '')
        else body = jars[url.href] ?? null
        return Object.assign(require('stream').Readable.from([Buffer.from(body ?? '')]), { statusCode: body === null ? 404 : 200 })
    } })
    assert.deepStrictEqual((await client().versions('26.2')).map(v => v.version), ['0.31.0-beta.1', '0.30.2', '0.30.0-beta.2'], 'built on a Fabric that is new enough')
    assert.strictEqual(await client().latest('26.2'), '0.30.2')
    assert.deepStrictEqual(await client().versions('1.14'), [], 'an unsupported release')

    const fabricVersions = async gameVersion => (await FabricLoader.createClient({ userAgent: 'test', request: async url =>
        Object.assign(require('stream').Readable.from([Buffer.from(fabricSites(url) || '')]), { statusCode: fabricSites(url) ? 200 : 404 })
    }).versions(gameVersion)).map(v => v.version)
    assert.deepStrictEqual(await fabricVersions('26.2'), ['0.20.1', '0.20.0', '0.18.4'])
    assert.deepStrictEqual(await fabricVersions('26.2.7'), ['0.20.1', '0.20.0', '0.18.4'], 'a hotfix without a build of its own')
    needs = '>=0.20.0'
    assert.deepStrictEqual(await fabricVersions('26.2'), ['0.20.1', '0.20.0'])
    assert.deepStrictEqual((await client().versions('26.2')).map(v => v.version), ['0.31.0-beta.1', '0.30.2'], 'the newest Quilts when all are behind Fabric')
    // Nobody says what fits: a release without Fabric API, a lost answer, one that fits nothing.
    assert.deepStrictEqual(await fabricVersions('26.5'), ['0.20.1'])
    for(needs of ['', '>=9', 'what']) assert.deepStrictEqual(await fabricVersions('26.2'), ['0.20.1'], needs)
    needs = '>=0.18.4'

    const options = { instanceDir: path.join(tmp, 'quilt'), libraryDir: path.join(tmp, 'libraries'), gameVersion: '26.2', version: '0.30.2' }
    const installed = () => FabricLoader.installed(options.instanceDir, options.libraryDir, '26.2', '0.30.2')
    for(const change of [
        { libraries: [libraries[0], { ...libraries[1], url: 'https://example.com/' }] },
        { mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient' },
        { libraries: [libraries[0]] }
    ]){
        await assert.rejects(client(change).ensure(options), /Quilt sent .* not expected/)
    }
    assert.strictEqual(installed(), null)
    await client().ensure(options)
    assert.strictEqual(installed().manifest.mainClass, profile.mainClass)
    asked = 0
    await client().ensure(options)
    assert.strictEqual(asked, 0, 'an installed loader starts without the network')
}

async function main(){
    // What may be offered.
    const manifest = { versions: ['26.4.1', '1.19', '1.18.2', '1.8', '1.7.10', '1.7.9', '1.6.4'].map(id => ({ id, type: 'release' })).concat({ id: '25w14craftmine', type: 'snapshot' }) }
    assert.deepStrictEqual(CustomVersions.playableReleases(manifest), ['26.4.1', '1.19', '1.18.2', '1.8', '1.7.10'])
    // ARM Macs and Windows computers need another kind of Java, for releases Mojang never built for them.
    assert.deepStrictEqual(['26.4.1', '1.19', '1.18.2', '1.7.10'].map(v => CustomVersions.needsIntelJava(v, 'darwin', 'arm64')), [false, false, true, true])
    assert.strictEqual(CustomVersions.needsIntelJava('1.7.10', 'darwin', 'x64'), false)
    assert.deepStrictEqual(['26.4.1', '1.19', '1.18.2'].map(v => CustomVersions.needsIntelJava(v, 'win32', 'arm64')), [false, false, true])
    assert.strictEqual(CustomVersions.needsIntelJava('1.7.10', 'win32', 'x64'), false)
    assert.strictEqual(CustomVersions.needsIntelJava('1.7.10', 'linux', 'arm64'), false)

    for(const [versionJson, java] of [[{ javaVersion: { majorVersion: 25 } }, 25], [{ javaVersion: { majorVersion: 16 } }, 17], [{}, 8]]){
        assert.strictEqual(CustomVersions.javaMajor(versionJson), java)
    }

    // A page in a frame would get Node.
    assert.match(fs.readFileSync(path.join(__dirname, '../app/app.ejs'), 'utf8'), /Content-Security-Policy" content="frame-src 'none'; object-src 'none'; /)
    LangLoader.loadLanguage('en_US')
    assert.strictEqual(LangLoader.queryJS('worlds.playTitle', { world: 'Cash$$ $&' }), 'Play Cash$$ $&')

    // Names reach innerHTML, and ids reach the file system.
    assert.strictEqual(CustomVersions.cleanName(' <img src=x onerror="a()"> '), 'img src=x onerror=a()')
    const record = CustomVersions.newRecord('1.12.2', '', 8)
    assert.strictEqual(record.name, '1.12.2')
    assert.ok(CustomVersions.isValid(record))
    for(const bad of [{ id: '../x' }, { id: 'custom-../..' + path.sep }, { minecraft: '1.21/..' }, { java: '8' }, { loader: { type: 'other' } }]){
        assert.ok(!CustomVersions.isValid({ ...record, ...bad }), JSON.stringify(bad))
    }

    // A version with a loader needs the loader's version, and says which it has.
    const quilt = CustomVersions.newRecord('26.2', '', 25, { type: 'quilt', version: '0.30.2' })
    assert.strictEqual(quilt.name, '26.2 Quilt')
    assert.ok(CustomVersions.isValid(quilt))
    for(const loader of [{ type: 'quilt' }, { type: 'quilt', version: '../1' }, { type: 'liteloader', version: '1' }]){
        assert.ok(!CustomVersions.isValid({ ...quilt, loader }), JSON.stringify(loader))
    }
    const raw = CustomVersions.toRawServer(quilt)
    assert.deepStrictEqual([raw.loader, raw.loaderVersion, raw.description], ['quilt', '0.30.2', 'Quilt 0.30.2'])
    assert.strictEqual(CustomVersions.loaderOf({ rawServer: raw, modules: [] }), 'quilt')
    assert.strictEqual(CustomVersions.loaderOf({ rawServer: {}, modules: [{ rawModule: { type: 'Fabric' } }] }), 'fabric')
    assert.strictEqual(CustomVersions.loaderOf({ rawServer: {}, modules: [] }), 'forge')
    assert.deepStrictEqual(['vanilla', 'fabric', 'quilt'].map(loader => CustomVersions.usesFabricMods({ rawServer: { loader }, modules: [] })), [false, true, true])

    assert.deepStrictEqual(['quilt', 'fabric', 'forge'].map(CustomVersions.modLoaders), [['quilt', 'fabric'], ['fabric'], ['forge']])

    await loaders()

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
    const distribution = { version: '1.0.0', servers: [{ id: 'Official-1.21.4', name: 'Official', minecraftVersion: '1.21.4', address: 'localhost', mainServer: true, discord: { shortId: 'Official' }, javaOptions: { supported: '>=21', suggestedMajor: 21 }, modules: [] }] }
    fs.writeJsonSync(distroFile, distribution)
    DistroAPI.commonDir = path.join(tmp, 'common')
    DistroAPI.instanceDir = path.join(tmp, 'instances')
    // No server and no saved copy: only the player's own versions, and nothing is written.
    const pullRemote = DistroAPI.pullRemote
    DistroAPI.pullRemote = async () => ({ data: null })
    const alone = await DistroAPI.getDistribution()
    assert.deepStrictEqual(alone.servers.map(serv => serv.rawServer.id), [record.id])
    assert.strictEqual(alone.getMainServer().rawServer.id, record.id)
    assert.ok(!fs.existsSync(path.join(tmp, 'distribution.json')))
    DistroAPI.pullRemote = pullRemote
    DistroAPI.rawDistribution = null

    DistroAPI.toggleDevMode(true)
    const listed = () => distro.servers.map(serv => serv.rawServer.id)
    const distro = await DistroAPI.getDistribution()
    assert.deepStrictEqual(listed(), ['Official-1.21.4', record.id])
    const custom = distro.getServerById(record.id)
    assert.strictEqual(custom.effectiveJavaOptions.suggestedMajor, 8)
    assert.strictEqual(custom.effectiveJavaOptions.supported, '8.x')
    assert.strictEqual(custom.rawServer.discord.shortId, '1.12.2')
    assert.strictEqual(distro.getMainServer().rawServer.id, 'Official-1.21.4')
    // The distribution says 21 or newer, the launcher takes 21 itself.
    assert.strictEqual(distro.getMainServer().effectiveJavaOptions.supported, '21.x')
    assert.strictEqual(distro.rawDistribution.servers.length, 1)
    assert.strictEqual(await DistroAPI.getDistribution(), distro)

    ConfigManager.renameCustomVersion(record.id, '<Survival>')
    assert.strictEqual(ConfigManager.getCustomVersions()[0].name, 'Survival')
    ConfigManager.addCustomVersion(quilt)
    ConfigManager.setCustomLoaderVersion(quilt.id, '0.29.2')
    assert.strictEqual(ConfigManager.getCustomVersions().find(v => v.id === quilt.id).loader.version, '0.29.2')
    ConfigManager.removeCustomVersion(quilt.id)
    // A window size of its own also counts while the general setting is fullscreen.
    ConfigManager.importLaunchSettings(record.id, { width: 1280, height: 720 })
    assert.deepStrictEqual(ConfigManager.getLaunchOverrides(record.id), { fullscreen: false, width: 1280, height: 720 })
    ConfigManager.addPlayTime(record.id, 90)
    ConfigManager.addPlayTime(record.id, 30)
    ConfigManager.addPlayTime('PlayClan-26.2', 60)
    ConfigManager.addPlayTime(record.id, NaN)
    assert.deepStrictEqual([ConfigManager.getPlayTime(record.id), ConfigManager.getPlayTime()], [120, 180])
    ConfigManager.removeCustomVersion(record.id)
    // Deleting a version takes nothing off the total.
    assert.deepStrictEqual([ConfigManager.getPlayTime(record.id), ConfigManager.getPlayTime()], [0, 180])
    DistroAPI.listCustomVersions()
    assert.deepStrictEqual(listed(), ['Official-1.21.4'])
    assert.deepStrictEqual(fs.readJsonSync(distroFile), distribution)

    // The automatic offer to bring data over never takes it from the player's own version.
    const instances = path.join(tmp, 'instances')
    fs.outputFileSync(path.join(instances, record.id, 'logs', 'latest.log'), 'played')
    assert.strictEqual(DropinModUtil.findVersionToBringFrom(instances, 'Official-1.21.4', '1.21.4'), null)
    assert.strictEqual(DropinModUtil.hasPlayed(instances), false)

    await installers()
    await oldForge()
    await intelJava()
    await copying()
    console.log('check-custom passed')
}

// A release before 1.19 on Apple Silicon takes an Intel Java of its own major, and nothing else.
async function intelJava(){
    const jvm = (version, arch) => ({ 'java.version': version, 'java.vendor': 'test', 'os.arch': arch, 'sun.arch.data.model': '64' })
    Object.assign(jvms, { arm17: jvm('17.0.12', 'aarch64'), intel21: jvm('21.0.4', 'x86_64') })
    const options = { intel: true, suggestedMajor: 17, supported: '17.x' }
    assert.strictEqual(await JavaRuntime.discover(tmp, options), null, 'an Apple Silicon Java or another major was taken')
    assert.strictEqual(await JavaRuntime.validate('arm17', options), null)
    Object.assign(jvms, { intelOld: jvm('17.0.2', 'x86_64'), intelNew: jvm('17.0.12', 'x86_64') })
    assert.strictEqual((await JavaRuntime.discover(tmp, options)).path, 'intelNew')
    assert.strictEqual((await JavaRuntime.validate('intelOld', options)).semver.major, 17)
    // Windows has its own name for the same kind.
    Object.assign(jvms, { windows: jvm('17.0.12', 'amd64') })
    assert.strictEqual((await JavaRuntime.validate('windows', options)).semver.major, 17)
}

// NeoForge is fetched and run. Forge is only run once the player handed over the published file.
async function installers(){
    const sha1 = data => require('crypto').createHash('sha1').update(data).digest('hex')
    const AdmZip = require('adm-zip')
    const commonDir = path.join(tmp, 'installers-common')
    const zip = new AdmZip()
    zip.addFile('install_profile.json', Buffer.from(JSON.stringify({ version: '26.2-forge-65.1.10' })))
    const forgeJar = zip.toBuffer()
    const picked = path.join(tmp, 'forge-installer.jar')
    fs.writeFileSync(picked, forgeJar)

    const published = {
        'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge': JSON.stringify({ versions: ['26.2.0.9', '26.2.0.95', '26.2.1.0', '26.4.1.0-beta', '21.0.1', '21.1.2'] }),
        'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json': JSON.stringify({ promos: { '26.2-recommended': '65.1.10', '26.2-latest': '65.1.10', '1.12.2-latest': '14.23.5.2860' } }),
        'https://maven.minecraftforge.net/net/minecraftforge/forge/26.2-65.1.10/forge-26.2-65.1.10-installer.jar.sha1': sha1(forgeJar),
        'https://maven.neoforged.net/releases/net/neoforged/neoforge/26.2.0.95/neoforge-26.2.0.95-installer.jar': 'neo',
        'https://maven.neoforged.net/releases/net/neoforged/neoforge/26.2.0.95/neoforge-26.2.0.95-installer.jar.sha1': sha1('neo')
    }
    const request = async url => {
        const body = published[url.href]
        return { statusCode: body == null ? 404 : 200, resume(){}, toArray: async () => [Buffer.from(body)] }
    }

    let runs = 0
    let leaveOut = false
    const run = async (java, args) => {
        runs++
        const id = args[2].includes('neoforge') ? 'neoforge-26.2.0.95' : '26.2-forge-65.1.10'
        assert.ok(fs.existsSync(path.join(commonDir, 'launcher_profiles.json')))
        const artifact = 'net/example/lib/1/lib-1-universal.jar'
        fs.outputJsonSync(path.join(commonDir, 'versions', id, `${id}.json`), { id, libraries: [{ name: 'net.example:lib:1:universal', downloads: { artifact: { path: artifact } } }] })
        if(!leaveOut) fs.outputFileSync(path.join(commonDir, 'libraries', artifact), 'lib')
    }
    const neo = InstallerLoader.createClient({ userAgent: 'test', type: 'neoforge', request, run })
    const forge = InstallerLoader.createClient({ userAgent: 'test', type: 'forge', request, run })

    assert.deepStrictEqual((await neo.versions('26.2')).map(v => v.version), ['26.2.0.95', '26.2.0.9'])
    assert.deepStrictEqual(await neo.versions('26.4.1'), [{ version: '26.4.1.0-beta', stable: false }])
    assert.deepStrictEqual((await neo.versions('1.21')).map(v => v.version), ['21.0.1'])
    assert.deepStrictEqual((await forge.versions('26.2')).map(v => v.version), ['65.1.10'])
    assert.deepStrictEqual((await forge.versions('1.12.2')).map(v => v.version), ['14.23.5.2860'])
    assert.deepStrictEqual(await forge.versions('1.6.4'), [])

    const options = { commonDir, gameVersion: '26.2', version: '26.2.0.95', java: 'java' }
    leaveOut = true
    await assert.rejects(neo.ensure(options), /left some files out/)
    assert.strictEqual(InstallerLoader.installed(commonDir, 'neoforge-26.2.0.95'), null)
    leaveOut = false
    const done = await neo.ensure(options)
    await neo.ensure(options)
    assert.strictEqual(runs, 2)
    assert.deepStrictEqual(Object.keys(InstallerLoader.classpath(done, 'libs')), ['net.example:lib:universal'])

    const forgeOptions = { ...options, version: '65.1.10' }
    await assert.rejects(forge.ensure(forgeOptions), { code: 'installerMissing' })
    await assert.rejects(forge.importInstaller({ file: picked, commonDir, gameVersion: '26.4' }), { code: 'wrongMinecraft' })
    fs.writeFileSync(picked, Buffer.concat([forgeJar, Buffer.from('x')]))
    await assert.rejects(forge.importInstaller({ file: picked, commonDir, gameVersion: '26.2' }), { code: 'mismatch' })
    fs.writeFileSync(picked, 'not a jar')
    await assert.rejects(forge.importInstaller({ file: picked, commonDir, gameVersion: '26.2' }), { code: 'notInstaller' })
    fs.writeFileSync(picked, forgeJar)
    assert.strictEqual(await forge.importInstaller({ file: picked, commonDir, gameVersion: '26.2' }), '65.1.10')
    // Changed after it was taken in, so it is not run.
    const kept = path.join(commonDir, 'installers', 'forge-26.2-65.1.10-installer.jar')
    fs.appendFileSync(kept, 'x')
    leaveOut = false
    fs.removeSync(path.join(commonDir, 'libraries'))
    await assert.rejects(forge.ensure(forgeOptions), { code: 'mismatch' })
    fs.writeFileSync(kept, forgeJar)
    await forge.ensure(forgeOptions)
    assert.strictEqual(runs, 3)
}

// Copying into a new version takes worlds and settings, leaves packs behind and only reads the source.
async function copying(){
    const from = path.join(tmp, 'official-minecraft')
    const to = path.join(tmp, 'new-version')
    for(const [file, text] of [['options.txt', 'key_key.jump:key.keyboard.space\n'], ['saves/My World/level.dat', 'world'], ['screenshots/a.png', 'shot'], ['servers.dat', 'list'], ['resourcepacks/Old.zip', 'pack'], ['mods/a.jar', 'mod']]){
        fs.outputFileSync(path.join(from, file), text)
    }
    fs.ensureDirSync(to)
    const tree = dir => fs.readdirSync(dir, { recursive: true }).map(String).sort()
        .map(name => [name, fs.statSync(path.join(dir, name)).isFile() ? fs.readFileSync(path.join(dir, name), 'utf8') : ''])
    const before = tree(from)
    const side = dir => ({ dir, fabric: false, shipped: new Set() })
    await DropinModUtil.bringOver(side(from), side(to))
    assert.deepStrictEqual(tree(from), before)
    assert.deepStrictEqual(tree(to).filter(([, text]) => text).map(([name]) => name.replaceAll('\\', '/')),
        ['options.txt', 'saves/My World/level.dat', 'screenshots/a.png', 'servers.dat'])
}

// A Forge installer before 1.12.2 is not run. The launcher fetches what it lists and writes the version file.
async function oldForge(){
    const sha1 = data => require('crypto').createHash('sha1').update(data).digest('hex')
    const AdmZip = require('adm-zip')
    const commonDir = path.join(tmp, 'old-forge-common')
    const profile = url => ({
        install: { path: 'net.minecraftforge:forge:1.7.10-10.13.4.1614-1.7.10', minecraft: '1.7.10', filePath: 'universal.jar' },
        versionInfo: { mainClass: 'net.minecraft.launchwrapper.Launch', minecraftArguments: '--tweakClass Tweaker', libraries: [
            { name: 'net.minecraftforge:forge:1.7.10-10.13.4.1614-1.7.10', url: 'https://maven.minecraftforge.net/' },
            { name: 'net.minecraft:launchwrapper:1.12' },
            { name: 'com.typesafe:config:1.2.1', url, checksums: [sha1('config')] },
            { name: 'org.example:server-only:1', clientreq: false }
        ] }
    })
    const installer = url => {
        const zip = new AdmZip()
        zip.addFile('install_profile.json', Buffer.from(JSON.stringify(profile(url))))
        zip.addFile('universal.jar', Buffer.from('forge'))
        const file = path.join(tmp, 'old-forge.jar')
        fs.writeFileSync(file, zip.toBuffer())
        return file
    }
    const picked = installer('http://files.minecraftforge.net/maven/')
    const published = {
        'https://maven.minecraftforge.net/net/minecraftforge/forge/1.7.10-10.13.4.1614-1.7.10/forge-1.7.10-10.13.4.1614-1.7.10-installer.jar.sha1': sha1(fs.readFileSync(picked)),
        'https://libraries.minecraft.net/net/minecraft/launchwrapper/1.12/launchwrapper-1.12.jar.sha1': sha1('wrapper'),
        'https://libraries.minecraft.net/net/minecraft/launchwrapper/1.12/launchwrapper-1.12.jar': 'wrapper',
        'https://maven.minecraftforge.net/com/typesafe/config/1.2.1/config-1.2.1.jar': 'config'
    }
    const request = async url => {
        const body = published[url.href]
        return { statusCode: body == null ? 404 : 200, resume(){}, toArray: async () => [Buffer.from(body)] }
    }
    const forge = InstallerLoader.createClient({ userAgent: 'test', type: 'forge', request, run: () => assert.fail('an old installer was run') })

    // The version an unchecked file names is shown to the player, so markup in it must not get through.
    const markup = '<meta http-equiv="refresh" content="0">'
    const zip = new AdmZip()
    zip.addFile('install_profile.json', Buffer.from(JSON.stringify({ install: { minecraft: markup, path: `net.minecraftforge:forge:${markup}-1` } })))
    fs.writeFileSync(path.join(tmp, 'markup.jar'), zip.toBuffer())
    await assert.rejects(forge.importInstaller({ file: path.join(tmp, 'markup.jar'), commonDir, gameVersion: '1.7.10' }), { code: 'notInstaller' })

    const version = await forge.importInstaller({ file: picked, commonDir, gameVersion: '1.7.10' })
    assert.strictEqual(version, '10.13.4.1614-1.7.10')
    const done = await forge.ensure({ commonDir, gameVersion: '1.7.10', version, java: 'java' })
    assert.strictEqual(done.minecraftArguments, '--tweakClass Tweaker')
    assert.deepStrictEqual(Object.values(InstallerLoader.classpath(done, path.join(commonDir, 'libraries'))).map(file => fs.readFileSync(file, 'utf8')),
        ['forge', 'wrapper', 'config'])

    // A library from anywhere else stops the install.
    const elsewhere = installer('https://example.invalid/maven/')
    published[Object.keys(published)[0]] = sha1(fs.readFileSync(elsewhere))
    await forge.importInstaller({ file: elsewhere, commonDir, gameVersion: '1.7.10' })
    await fs.remove(path.join(commonDir, 'versions'))
    await assert.rejects(forge.ensure({ commonDir, gameVersion: '1.7.10', version, java: 'java' }), /not expected/)
}

// Which version of a modpack is offered in place of the installed one.
function packUpdates(){
    const version = (id, day, game, type = 'release', more = {}) => ({ id, date_published: `2026-01-${day}`, game_versions: [game], version_type: type, loaders: ['fabric'], files: [{}], ...more })
    const offered = (versions, installed = {}) => CustomVersions.packUpdate(versions, {
        minecraft: '26.2', loader: { type: 'fabric' }, modpack: { date: '2026-01-10', type: 'release', ...installed }
    })?.id
    assert.strictEqual(offered([version('same', 11, '26.2'), version('later', 12, '26.3')]), 'same', 'the same Minecraft first')
    assert.strictEqual(offered([version('now', 10, '26.2'), version('later', 12, '26.3')]), 'later')
    assert.strictEqual(offered([version('older game', 12, '26.1'), version('beta', 12, '26.2', 'beta'), version('snapshot', 12, '26.3-snapshot-1'),
        version('server', 12, '26.2', 'release', { environment: 'dedicated_server_only' }), version('forge', 12, '26.2', 'release', { loaders: ['forge'] })]), undefined)
    assert.strictEqual(offered([version('beta', 12, '26.2', 'beta')], { type: 'beta' }), 'beta')
    const rawServer = CustomVersions.toRawServer({ ...CustomVersions.newRecord('26.2', 'a', 25), modpack: { number: '<b>1', icon: 'https://cdn.modrinth.com/a.png"onerror="x' } })
    assert.deepStrictEqual([rawServer.version, rawServer.icon], ['b1', CustomVersions.BLOCK_ICON], 'both go into HTML')
}

// The window's scripts share one scope, where a second function of the same name silently replaces the first.
const scripts = path.join(__dirname, '..', 'app', 'assets', 'js', 'scripts')
const names = fs.readdirSync(scripts).flatMap(file => [...fs.readFileSync(path.join(scripts, file), 'utf8').matchAll(/^(?:async )?function\*? (\w+)/gm)].map(m => m[1]))
assert.deepStrictEqual(names.filter((name, i) => names.indexOf(name) !== i), [], 'function names used twice')

packUpdates()
main().finally(() => fs.removeSync(tmp)).catch(err => {
    console.error(err)
    process.exit(1)
})
