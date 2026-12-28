// Self check of the Modrinth code, without the network: node scripts/check-modrinth.js
const assert = require('assert')
const crypto = require('crypto')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const { Readable } = require('stream')
const AdmZip = require('adm-zip')

const assets = path.join(__dirname, '..', 'app', 'assets', 'js')
const { createClient, preferredVersion, safeFileName, projectOfUrl } = require(path.join(assets, 'modrinth'))
const compat = require(path.join(assets, 'modcompat'))
const store = require(path.join(assets, 'modstore'))
const { createCache, fileId } = require(path.join(assets, 'modcache'))
const packs = require(path.join(assets, 'packstore'))

const sha512 = data => crypto.createHash('sha512').update(data).digest('hex')

function answer(statusCode, body, headers = {}){
    const res = Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body ?? {}))])
    return Object.assign(res, { statusCode, headers })
}

function fakeClient(files = {}, extra = {}){
    const calls = []
    const client = createClient({ userAgent: 'check', ...extra, request: async (url, options) => {
        calls.push({ url: String(url), options })
        const hit = Object.entries(files).find(([part]) => String(url).includes(part))
        if(!hit) return answer(404)
        return typeof hit[1] === 'function' ? hit[1]() : answer(200, hit[1])
    } })
    return { client, calls }
}

async function rejects(promise, code){
    await assert.rejects(promise, err => err.code === code, `expected ${code}`)
}

function jar(file, meta){
    const zip = new AdmZip()
    zip.addFile('fabric.mod.json', Buffer.from(JSON.stringify(meta)))
    fs.ensureDirSync(path.dirname(file))
    zip.writeZip(file)
    return fs.readFileSync(file)
}

function packModule(id, file, md5){
    return {
        rawModule: { type: 'FabricMod', artifact: { MD5: md5 } },
        subModules: [],
        getVersionlessMavenIdentifier: () => id,
        getPath: () => file
    }
}

const version = (id, project, files, more = {}) => ({
    id, project_id: project, files, dependencies: [], loaders: ['fabric'], game_versions: ['26.2'],
    version_type: 'release', date_published: '2026-01-01', ...more
})

async function client(){
    const { client, calls } = fakeClient({ '/search': { hits: [] } })
    await client.search({ query: 'a', loader: 'fabric', gameVersion: '26.2' })
    await client.search({ query: 'a', loader: 'fabric', gameVersion: '26.2' })
    assert.strictEqual(calls.length, 1, 'a repeated call is answered from memory')
    assert.strictEqual(calls[0].options.headers['User-Agent'], 'check')
    const facets = JSON.parse(new URL(calls[0].url).searchParams.get('facets'))
    assert.deepStrictEqual(facets.slice(0, 3), [['project_type:mod'], ['categories:fabric'], ['versions:26.2']])
    await client.search({ type: 'resourcepack', loader: 'minecraft', gameVersion: '26.2' })
    assert.deepStrictEqual(JSON.parse(new URL(calls[1].url).searchParams.get('facets')),
        [['project_type:resourcepack'], ['categories:minecraft'], ['versions:26.2']], 'packs have no client or server side')
    await client.search({ type: 'modpack' })
    assert.deepStrictEqual(JSON.parse(new URL(calls[2].url).searchParams.get('facets')), [['project_type:modpack']], 'a modpack brings its own loader and version')

    await rejects(client.version('gone'), 'notfound')
    await rejects(fakeClient({ '/version': () => answer(410) }).client.version('x'), 'gone')

    const offline = createClient({ userAgent: 'check', request: async () => { throw new Error('ENOTFOUND') } })
    await rejects(offline.version('x'), 'offline')

    let agreed = false
    const asked = fakeClient({ '/version': { id: 'x' }, 'icon.png': Buffer.from('png') }, { allowed: () => agreed })
    await rejects(asked.client.version('x'), 'off')
    await rejects(asked.client.image('https://cdn.modrinth.com/icon.png'), 'off')
    assert.strictEqual(asked.calls.length, 0, 'nothing is sent before the player agrees')
    agreed = true
    await asked.client.version('x')
    assert.strictEqual(asked.calls.length, 1)

    let time = 0
    const limited = fakeClient({ '/version': () => answer(429, {}, { 'x-ratelimit-reset': '30' }) }, { now: () => time })
    await rejects(limited.client.version('a'), 'ratelimit')
    await rejects(limited.client.version('b'), 'ratelimit')
    assert.strictEqual(limited.calls.length, 1, 'nothing is sent until the window resets')
    time = 31000
    await rejects(limited.client.version('c'), 'ratelimit')
    assert.strictEqual(limited.calls.length, 2)

    for(const bad of ['../x.jar', 'a/b.jar', '.hidden.jar', 'x.exe', 'C:\\x.jar', 'x\n.jar']){
        assert.throws(() => safeFileName(bad), undefined, bad)
    }
    assert.strictEqual(safeFileName('sodium-0.9.4+mc26.2.jar'), 'sodium-0.9.4+mc26.2.jar')

    const list = [
        { id: 'a', version_type: 'alpha', date_published: '2026-03' },
        { id: 'b', version_type: 'beta', date_published: '2026-02' },
        { id: 'r', version_type: 'release', date_published: '2026-01' }
    ]
    assert.strictEqual(preferredVersion(list).id, 'r')
    assert.strictEqual(preferredVersion(list.slice(0, 2)).id, 'b')
}

async function downloads(dir){
    const body = Buffer.from('a jar')
    const file = { filename: 'm.jar', url: 'https://cdn.modrinth.com/data/m.jar', hashes: { sha512: sha512(body) } }
    const { client } = fakeClient({ 'm.jar': () => answer(200, body) })
    assert.deepStrictEqual(fs.readFileSync(await client.download(file, path.join(dir, 'good'))), body)

    await rejects(client.download({ ...file, hashes: { sha512: 'f'.repeat(128) } }, path.join(dir, 'bad')), 'badfile')
    assert.deepStrictEqual(fs.readdirSync(path.join(dir, 'bad')), [], 'a wrong hash leaves no file behind')
    await rejects(client.download({ ...file, url: 'https://example.com/m.jar' }, dir), 'badfile')
}

function ranges(){
    const { matches } = compat
    assert.strictEqual(matches('0.9.4+mc26.2', '0.9.x'), true)
    assert.strictEqual(matches('0.10.0', '0.9.x'), false)
    assert.strictEqual(matches('1.11.1+mc26.2', '<=1.11.1'), true)
    assert.strictEqual(matches('1.11.2', '<=1.11.1'), false)
    assert.strictEqual(matches('0.9.1+mc26.2', '>=0.9.1+mc26.2'), true)
    assert.strictEqual(matches('26.2', '>=26.2-'), true)
    assert.strictEqual(matches('26.2-beta.1', '>=26.2'), false)
    assert.strictEqual(matches('26.2.1', '~26.2'), true)
    assert.strictEqual(matches('26.3', '~26.2'), false)
    assert.strictEqual(matches('1.9', '^1.2'), true)
    assert.strictEqual(matches('2.0', '^1.2'), false)
    assert.strictEqual(matches('1.21.10', '>=1.21 <1.21.11'), true)
    assert.strictEqual(matches('1.21.10', ['1.20.x', '1.21.x']), true)
    assert.strictEqual(matches('weird', '>=1'), null)

    const mod = (id, v, more = {}) => ({ id, name: id, version: v, environment: '*', depends: {}, breaks: {}, provides: [], bundled: [], ...more })
    const env = { minecraft: '26.2', fabricloader: '0.19.3' }
    const iris = mod('iris', '1.11.2', { depends: { sodium: '0.9.x', minecraft: '26.2' } })
    const sodium = mod('sodium', '0.9.1', { breaks: { iris: '<=1.11.1' } })
    assert.deepStrictEqual(compat.findProblems([iris, sodium], env), [])
    assert.deepStrictEqual(compat.newProblems([iris, sodium], [iris, mod('sodium', '0.10.0')], env).map(p => p.key), ['depends:iris:sodium'])
    assert.deepStrictEqual(compat.newProblems([iris, sodium], [mod('iris', '1.11.0'), sodium], env).map(p => p.key), ['breaks:sodium:iris'])
    assert.strictEqual(compat.newProblems([iris], [iris, mod('iris', '1.11.2')], env)[0].kind, 'duplicate')
    assert.strictEqual(compat.findProblems([mod('a', '1', { depends: { fabricloader: '>=0.20' } })], env).length, 1)

    // An update that needs a second one passes only together with it.
    const items = [{ key: 'iris', enabled: true, meta: iris }, { key: 'sodium', enabled: true, meta: sodium }]
    const newIris = { item: items[0], meta: mod('iris', '2.0.0', { depends: { sodium: '0.10.x' } }) }
    const newSodium = { item: items[1], meta: mod('sodium', '0.10.0') }
    assert.strictEqual(store.checkStaged(items, [newIris, newSodium], env).ok.length, 2)
    const alone = store.checkStaged(items, [newSodium], env)
    assert.strictEqual(alone.ok.length, 0)
    assert.strictEqual(alone.blocked[0].problem.mod.id, 'iris')

    // Only the update that declares a clash stays out, when the other one is fine without it.
    const here = [
        { key: 'iris', enabled: true, meta: mod('iris', '1.11.2', { depends: { sodium: '0.9.x' } }) },
        { key: 'sodium', enabled: true, meta: mod('sodium', '0.9.1') }
    ]
    const laterIris = { item: here[0], meta: mod('iris', '1.11.4', { depends: { sodium: '0.9.x' } }) }
    const pickySodium = { item: here[1], meta: mod('sodium', '0.9.4', { breaks: { iris: '<=1.11.4' } }) }
    const picky = store.checkStaged(here, [laterIris, pickySodium], env)
    assert.deepStrictEqual(picky.ok.map(e => e.item.key), ['iris'])
    assert.deepStrictEqual(picky.blocked.map(b => b.entry.item.key), ['sodium'])

    // Built for a newer Sodium than can go in: it waits, although its jar would load.
    const waiting = { ...laterIris, builtFor: [{ project: 'S', name: 'Sodium' }] }
    const held = store.checkStaged(here, [waiting, { ...pickySodium, version: { project_id: 'S' } }], env)
    assert.deepStrictEqual(held.ok, [])
    assert.deepStrictEqual(held.blocked.map(b => b.problem.kind), ['breaks', 'waits'])
    const calmSodium = { item: here[1], meta: mod('sodium', '0.9.2'), version: { project_id: 'S' } }
    assert.strictEqual(store.checkStaged(here, [waiting, calmSodium], env).ok.length, 2)

    // A dependency may be bundled inside another jar, or missing altogether.
    const needs = mod('needs', '1', { depends: { lib: '>=2' } })
    assert.strictEqual(compat.findProblems([needs], env)[0].kind, 'missing')
    assert.deepStrictEqual(compat.findProblems([needs, mod('host', '1', { bundled: [{ id: 'lib', version: '1' }, { id: 'lib', version: '2' }] })], env), [])
    assert.deepStrictEqual(compat.findProblems([mod('s', '1', { environment: 'server', depends: { nothing: '*' } })], env), [])
}

function fixes(){
    const mod = (id, v, more = {}) => ({ id, name: id, version: v, environment: '*', depends: {}, breaks: {}, provides: [], bundled: [], ...more })
    const env = { minecraft: '26.2', fabricloader: '0.19.3' }
    const item = (kind, meta, more = {}) => ({ kind, meta, enabled: true, required: false, ...more })
    const plan = items => {
        const { actions, unfixed } = compat.planFixes(items, env)
        return { done: actions.map(a => `${a.type} ${a.item.meta.id}`), unfixed: unfixed.map(p => p.key) }
    }
    const sodium = item('pack', mod('sodium', '0.9.1'))
    const iris = item('pack', mod('iris', '1.11.2', { depends: { sodium: '0.9.x' } }))

    assert.deepStrictEqual(plan([iris, sodium]), { done: [], unfixed: [] })
    const updated = item('pack', mod('sodium', '0.10.0'), { packMeta: sodium.meta })
    assert.deepStrictEqual(plan([iris, updated]), { done: ['revert sodium'], unfixed: [] })
    assert.deepStrictEqual(plan([iris, sodium, item('added', mod('sodium', '0.9.1'))]), { done: ['disable sodium'], unfixed: [] })
    assert.deepStrictEqual(plan([sodium, item('added', mod('old', '1', { breaks: { sodium: '*' } }))]), { done: ['disable old'], unfixed: [] })
    assert.deepStrictEqual(plan([iris, { ...sodium, enabled: false }]), { done: ['enable sodium'], unfixed: [] })
    // Turning one off can leave another without it.
    const lib = item('added', mod('lib', '1', { depends: { minecraft: '1.20.x' } }))
    const user = item('added', mod('user', '1', { depends: { lib: '*' } }))
    assert.deepStrictEqual(plan([lib, user]), { done: ['disable lib', 'disable user'], unfixed: [] })
    const must = (meta) => item('pack', meta, { required: true })
    assert.deepStrictEqual(plan([must(mod('a', '1', { depends: { gone: '*' } }))]), { done: [], unfixed: ['missing:a:gone'] })
}

async function disk(dir){
    const instance = path.join(dir, 'instance'), modsDir = path.join(instance, 'mods')
    const packJar = path.join(dir, 'common', 'sodium.jar')
    jar(packJar, { id: 'sodium', version: '1.0.0' })
    const pack = packModule('g:sodium', packJar, 'md5-a')
    const newBytes = jar(path.join(dir, 'src', 'sodium-2.jar'), { id: 'sodium', version: '2.0.0' })
    const added = path.join(modsDir, 'zoom-1.jar.disabled')
    const zoomBytes = jar(added, { id: 'zoom', version: '1' })
    const trash = async file => { await fs.remove(file); return true }
    const items = {
        pack: { key: 'g:sodium', kind: 'pack', md5: 'md5-a', path: packJar },
        zoom: { key: 'zoom-1.jar.disabled', kind: 'added', path: added }
    }
    const file = name => ({ filename: name, url: `https://cdn.modrinth.com/${name}`, hashes: { sha512: sha512(name === 'sodium-2.jar' ? newBytes : zoomBytes) } })
    const { client } = fakeClient({
        'sodium-2.jar': () => answer(200, newBytes),
        'zoom-2.jar': () => answer(200, zoomBytes),
        'lib-1.jar': () => answer(200, zoomBytes)
    })

    const staged = await store.stage(client, instance, [
        { item: items.pack, version: version('v2', 'P1', [file('sodium-2.jar')], { version_number: '2.0.0' }) },
        { item: items.zoom, version: version('z2', 'P2', [file('zoom-2.jar')]) }
    ])
    assert.strictEqual((await compat.readModMetadata(staged[0].path)).version, '2.0.0')
    await store.commit(instance, staged, { modsDir, trash })

    assert.strictEqual(store.overridePaths(instance, [pack]).get('g:sodium'), path.join(instance, 'modrinth-overrides', 'sodium-2.jar'))
    assert.ok(fs.existsSync(packJar), 'the pack jar stays where it is')
    assert.strictEqual(store.load(instance).overrides['g:sodium'].version, '2.0.0')
    assert.deepStrictEqual(fs.readdirSync(modsDir), ['zoom-2.jar.disabled'], 'a disabled mod stays disabled')
    assert.ok(!fs.existsSync(path.join(instance, 'modrinth-staging')))

    // The pack ships a new jar for this module: the override is dropped.
    const changed = packModule('g:sodium', packJar, 'md5-b')
    assert.strictEqual(store.overridePaths(instance, [changed]).size, 0)
    store.prune(instance, [changed])
    assert.deepStrictEqual(store.load(instance), { overrides: {} })
    assert.deepStrictEqual(fs.readdirSync(path.join(instance, 'modrinth-overrides')), [])

    // Going back to the pack's own version: what was downloaded for it is thrown away and
    // the override goes, while a library it newly needs still arrives.
    const newer = { item: items.pack, version: version('v2', 'P1', [file('sodium-2.jar')], { version_number: '2.0.0' }) }
    await store.commit(instance, await store.stage(client, instance, [newer]), { modsDir, trash })
    const back = await store.stage(client, instance, [
        { version: version('lib', 'P3', [file('lib-1.jar')]) },
        { item: items.pack, version: version('v1', 'P1', [file('sodium-2.jar')]) }
    ])
    await store.commit(instance, back, { modsDir, trash, toPack: 'g:sodium' })
    assert.deepStrictEqual(store.load(instance), { overrides: {} })
    assert.deepStrictEqual(fs.readdirSync(path.join(instance, 'modrinth-overrides')), [])
    assert.deepStrictEqual(fs.readdirSync(modsDir).sort(), ['lib-1.jar', 'zoom-2.jar.disabled'])
    assert.ok(fs.existsSync(packJar) && !fs.existsSync(path.join(instance, 'modrinth-staging')))
}

async function icons(dir){
    const file = path.join(dir, 'icons-src', 'a.jar')
    jar(file, { id: 'a', version: '1' })
    const url = 'https://cdn.modrinth.com/data/P/icon.png'
    const { client, calls } = fakeClient({ 'icon.png': () => answer(200, Buffer.from('png')) })
    const where = path.join(dir, 'cache')
    const saved = []
    await createCache(where).remember(client, [{ id: fileId(file), title: 'A', iconUrl: url }], id => saved.push(id))
    assert.deepStrictEqual(saved, [fileId(file)])

    // Offline, and after a restart or a switch off: the picture and name come from disk.
    fs.renameSync(file, `${file}.disabled`)
    const held = createCache(where).lookup(fileId(`${file}.disabled`))
    assert.strictEqual(held.title, 'A')
    assert.ok(held.icon.startsWith('file:') && held.icon.endsWith('.png'))
    await createCache(where).remember(client, [{ id: fileId(`${file}.disabled`), title: 'A', iconUrl: url }])
    assert.strictEqual(calls.length, 1, 'a held icon is not fetched again')

    // A pack mod is known by its project before it was ever downloaded.
    assert.strictEqual(projectOfUrl('https://cdn.modrinth.com/data/AANobbMI/versions/x/sodium.jar'), 'AANobbMI')
    assert.strictEqual(projectOfUrl('https://api.playclan.net/kliens/sodium.jar'), undefined)

    await rejects(client.image('https://example.com/x.png'), 'badfile')
    assert.strictEqual(createCache(where).lookup(null), null)
}

async function blocking(){
    const meta = (id, more = {}) => ({ id, version: '2', environment: '*', depends: {}, breaks: {}, provides: [], bundled: [], ...more })
    const bad = { breaks: { minecraft: '*' } }
    const item = key => ({ key, enabled: true })
    const lib = version('L1', 'lib', [])
    const run = (metas, needs) => {
        const plans = ['a', 'b'].map(key => ({ item: item(key), versions: [version(key, key, []), ...(needs.includes(key) ? [lib] : [])] }))
        const staged = store.updateEntries(plans).map(e => ({ ...e, meta: metas[e.version.project_id] }))
        const { ok, blocked } = store.checkStaged([], staged, { minecraft: '26.2' })
        return { ok: ok.map(e => e.version.project_id), blocked: blocked.filter(b => b.entry.item).map(b => b.entry.item.key) }
    }
    const good = { a: meta('a'), b: meta('b'), lib: meta('lib') }
    assert.deepStrictEqual(run(good, ['a', 'b']), { ok: ['lib', 'a', 'b'], blocked: [] })
    assert.deepStrictEqual(run({ ...good, lib: meta('lib', bad) }, ['b']), { ok: ['a'], blocked: ['b'] }, 'a bad library only stops who needs it')
    assert.deepStrictEqual(run({ ...good, a: meta('a', bad) }, ['a', 'b']), { ok: ['lib', 'b'], blocked: ['a'] }, 'a shared library stays for the other')
    assert.deepStrictEqual(run({ ...good, a: meta('a', bad) }, ['a']), { ok: ['b'], blocked: ['a'] }, 'a library nobody needs is left out')
}

// The launch check of helios-core only reads the pack's own jar, so an update must pass it.
async function distributionCheck(dir){
    const { HeliosDistribution } = require('helios-core/common')
    const { DistributionIndexProcessor } = require('helios-core/dl')
    const common = path.join(dir, 'h-common'), instances = path.join(dir, 'h-instances')
    const distribution = new HeliosDistribution({ version: '1', rss: '', servers: [{
        id: 'S', name: 'S', description: '', icon: '', version: '1', address: 'localhost', minecraftVersion: '26.2', mainServer: true, autoconnect: false,
        modules: [{ id: 'g:sodium:1@jar', name: 'Sodium', type: 'FabricMod', artifact: { size: 1, MD5: 'x', url: 'https://cdn.modrinth.com/data/P1/versions/v1/s.jar' } }]
    }] }, common, instances)
    const mod = distribution.getServerById('S').modules[0]
    const bytes = jar(mod.getPath(), { id: 'sodium', version: '1' })
    mod.rawModule.artifact.MD5 = crypto.createHash('md5').update(bytes).digest('hex')
    const invalid = async () => (await new DistributionIndexProcessor(common, distribution, 'S').validate(async () => {})).distribution

    const instance = path.join(instances, 'S'), newer = path.join(dir, 'h-src', 'sodium-2.jar')
    const newBytes = jar(newer, { id: 'sodium', version: '2' })
    await store.commit(instance, [{ path: newer, version: version('v2', 'P1', []), item: { key: 'g:sodium', kind: 'pack', md5: mod.rawModule.artifact.MD5 } }], {})
    const used = store.overridePaths(instance, [mod]).get('g:sodium')
    assert.deepStrictEqual(fs.readFileSync(used), newBytes, 'the game loads the update')
    assert.deepStrictEqual(await invalid(), [], 'and the file check has nothing to repair')

    fs.appendFileSync(mod.getPath(), 'damage')
    assert.strictEqual((await invalid()).length, 1, 'the check does notice a changed pack jar')
}

async function planning(){
    const at = (id, date, type = 'release') => ({ id, project_id: id[0], date_published: date, version_type: type })
    const items = [{ sha1: 'release' }, { sha1: 'beta' }, { sha1: 'unknown' }, { sha1: 'newest' }]
    const updates = store.planUpdates(items, {
        current: { release: at('r1', '1'), beta: at('b1', '1', 'beta'), newest: at('n2', '2') },
        releases: { release: at('r2', '2'), newest: at('n1', '1') },
        latest: { release: at('r3', '3', 'beta'), beta: at('b2', '2', 'beta') }
    })
    assert.deepStrictEqual(updates.map(u => u.version.id), ['r2', 'b2'], 'no beta for a release, no downgrade')

    // Two copies of one mod share a file name once updated, so only the one in use is offered it.
    const copy = (sha1, enabled, kind = 'added') => ({ sha1, enabled, kind })
    const copies = { current: { old: at('m1', '1'), mid: at('m2', '2'), top: at('m3', '3') }, latest: {},
        releases: { old: at('m3', '3'), mid: at('m3', '3'), top: at('m3', '3') } }
    const offered = (...list) => store.planUpdates(list, copies).map(u => u.item.sha1)
    assert.deepStrictEqual(offered(copy('mid', false), copy('old', true)), ['old'], 'the enabled copy')
    assert.deepStrictEqual(offered(copy('old', false), copy('mid', false)), ['mid'], 'else the newest')
    assert.deepStrictEqual(offered(copy('old', false), copy('top', true)), [], 'the one in use is up to date')
    assert.deepStrictEqual(offered(copy('old', true), copy('top', false)), [], 'the newest file is already there, switched off')
    assert.deepStrictEqual(offered(copy('old', true, 'pack'), copy('top', false)), ['old'], 'a pack mod updates into its own folder')

    const need = project => ({ project_id: project, version_id: null, dependency_type: 'required' })
    const lib = version('L1', 'lib', [])
    const fake = { projectVersions: async project => project === 'lib' ? [lib] : [], version: async () => lib, projects: async () => [] }
    const context = { loader: 'fabric', gameVersion: '26.2', installed: new Map([['api', { enabled: true }], ['off', { enabled: false }]]) }
    const wants = (...projects) => version('M1', 'mod', [], { dependencies: projects.map(need) })
    assert.deepStrictEqual((await store.resolveInstall(fake, wants('api', 'lib'), context)).versions.map(v => v.id), ['M1', 'L1'])
    assert.deepStrictEqual(await store.resolveInstall(fake, wants('off'), context), { error: 'disabled', project: 'off' })
    assert.deepStrictEqual(await store.resolveInstall(fake, wants('nothing'), context), { error: 'missing', project: 'nothing' })

    // A build shared with NeoForge lists what only NeoForge needs, which Fabric never asks for.
    const shared = fakeClient({ '/project/forgeonly/version': [], '/project/later/version': [],
        'ids=%5B%22forgeonly': [{ id: 'forgeonly', loaders: ['neoforge'] }], 'ids=%5B%22later': [{ id: 'later', loaders: ['fabric'] }] }).client
    assert.strictEqual((await store.resolveInstall(shared, wants('forgeonly'), context)).versions.length, 1)
    assert.deepStrictEqual(await store.resolveInstall(shared, wants('later'), context), { error: 'missing', project: 'later' })
    const clash = version('M2', 'mod', [], { dependencies: [{ project_id: 'api', dependency_type: 'incompatible' }] })
    assert.deepStrictEqual(await store.resolveInstall(fake, clash, context), { error: 'incompatible', project: 'api' })

    // Quilt takes Fabric files too, so every question names both loaders.
    const both = fakeClient({ '/search': { hits: [] }, '/project/lib/version': [], '/update': {} })
    await both.client.search({ loader: ['quilt', 'fabric'], gameVersion: '26.2' })
    await both.client.projectVersions('lib', ['quilt', 'fabric'], '26.2')
    await both.client.latestByHash(['a'], ['quilt', 'fabric'], '26.2')
    const asked = both.calls.map(call => new URL(call.url).searchParams)
    assert.deepStrictEqual(JSON.parse(asked[0].get('facets'))[1], ['categories:quilt', 'categories:fabric'])
    assert.deepStrictEqual(JSON.parse(asked[1].get('loaders')), ['quilt', 'fabric'])
    assert.deepStrictEqual(JSON.parse(both.calls[2].options.body).loaders, ['quilt', 'fabric'])
    const onQuilt = { ...context, loader: ['quilt', 'fabric'] }
    assert.deepStrictEqual((await store.resolveInstall(fake, wants('lib'), onQuilt)).versions.map(v => v.id), ['M1', 'L1'], 'a Fabric build of a dependency')
    assert.deepStrictEqual(await store.resolveInstall(shared, wants('later'), onQuilt), { error: 'missing', project: 'later' })
}

async function packFiles(dir){
    const instance = path.join(dir, 'packs-instance')
    const at = (...p) => path.join(instance, ...p)
    const read = p => fs.readFileSync(at(p), 'utf8')
    const zipped = (id, name, more) => {
        const data = Buffer.from(`${id} ${name}`)
        return { data, version: version(id, 'P1', [{ filename: name, url: `https://cdn.modrinth.com/${id}`, hashes: { sha512: sha512(data) } }], { version_number: id, ...more }) }
    }
    const files = {}
    const serve = z => { files[`cdn.modrinth.com/${z.version.id}`] = () => answer(200, z.data); return z.version }
    const { client } = fakeClient(files)
    const trashed = []
    const trash = async file => { trashed.push(path.basename(file)); await fs.remove(file); return true }
    const install = (kind, v, more = {}) => packs.install(client, instance, kind, v, { shipped: new Set(), trash, ...more })

    assert.strictEqual(await install('shader', serve(zipped('v1', 'Glow_1.zip'))), 'Glow_1.zip')
    assert.strictEqual(read('shaderpacks/Glow_1.zip'), 'v1 Glow_1.zip')

    // An update takes over what the game points at, shaders staying off if they were off.
    fs.outputFileSync(at('config/iris.properties'), 'enableShaders=false\nshaderPack=Glow_1.zip\n')
    fs.outputFileSync(at('shaderpacks/Glow_1.zip.txt'), 'BLOOM=false')
    await install('shader', serve(zipped('v2', 'Glow_2.zip')), { replaces: 'Glow_1.zip' })
    assert.strictEqual(read('config/iris.properties'), 'enableShaders=false\nshaderPack=Glow_2.zip\n')
    assert.strictEqual(read('shaderpacks/Glow_2.zip.txt'), 'BLOOM=false', 'the pack keeps its settings')
    assert.deepStrictEqual(trashed.splice(0), ['Glow_1.zip'])

    // The pack's own zip stays, the file check would only download it again.
    fs.outputFileSync(at('shaderpacks/Pack.zip'), 'shipped')
    const shipped = new Set(['shaderpacks/Pack.zip', 'shaderpacks/Later.zip'])
    fs.outputFileSync(at('config/iris.properties'), 'shaderPack=Pack.zip\n')
    await install('shader', serve(zipped('v3', 'Pack_2.zip')), { shipped, replaces: 'Pack.zip' })
    assert.strictEqual(read('shaderpacks/Pack.zip'), 'shipped')
    assert.strictEqual(read('config/iris.properties'), 'shaderPack=Pack_2.zip\n')

    // Going back to a version whose file is still here downloads nothing.
    assert.strictEqual(await install('shader', {}, { shipped, replaces: 'Pack_2.zip', existing: 'Pack.zip' }), 'Pack.zip')
    assert.strictEqual(read('config/iris.properties'), 'shaderPack=Pack.zip\n')
    assert.ok(!fs.existsSync(at('shaderpacks/Pack_2.zip')))
    assert.deepStrictEqual(trashed.splice(0), ['Pack_2.zip'])
    fs.outputFileSync(at('shaderpacks/Pack_2.zip'), 'v3')
    fs.outputFileSync(at('config/iris.properties'), 'shaderPack=Pack_2.zip\n')
    assert.deepStrictEqual(trashed, [])

    // A file deleted by hand since it was listed is downloaded again, not pointed at.
    const again = await install('shader', serve(zipped('v5', 'Gone.zip')), { shipped, replaces: 'Pack_2.zip', existing: 'Gone.zip' })
    assert.ok(fs.existsSync(at('shaderpacks', again)), 'the game is pointed at a file that is there')
    assert.deepStrictEqual(trashed.splice(0), ['Pack_2.zip'])
    fs.removeSync(at('shaderpacks', again))
    fs.outputFileSync(at('shaderpacks/Pack_2.zip'), 'v3')
    fs.outputFileSync(at('config/iris.properties'), 'shaderPack=Pack_2.zip\n')

    // Never written over, not even before the first start has downloaded it.
    assert.strictEqual(await install('shader', serve(zipped('v4', 'Pack.zip')), { shipped, replaces: 'Pack.zip' }), 'Pack (v4).zip')
    assert.strictEqual(await install('shader', serve(zipped('v5', 'Later.zip')), { shipped }), 'Later (v5).zip')
    assert.strictEqual(read('shaderpacks/Pack.zip'), 'shipped')

    // The same file name for the new version of your own pack simply takes its place.
    await install('texture', serve(zipped('t1', 'Faithful.zip')))
    fs.outputFileSync(at('options.txt'), 'fov:0.5\r\nresourcePacks:["vanilla","file/Faithful.zip"]\r\nincompatibleResourcePacks:[]\r\n')
    assert.strictEqual(await install('texture', serve(zipped('t2', 'Faithful.zip')), { replaces: 'Faithful.zip' }), 'Faithful.zip')
    assert.strictEqual(read('resourcepacks/Faithful.zip'), 't2 Faithful.zip')
    await install('texture', serve(zipped('t3', 'Faithful 3.zip')), { replaces: 'Faithful.zip' })
    assert.strictEqual(read('options.txt'), 'fov:0.5\r\nresourcePacks:["vanilla","file/Faithful 3.zip"]\r\nincompatibleResourcePacks:[]\r\n')

    const damaged = zipped('t4', 'Bad.zip')
    damaged.data = Buffer.from('not what was promised')
    await rejects(install('texture', serve(damaged)), 'badfile')
    await rejects(install('texture', serve(zipped('t5', 'evil.jar'))), 'badfile')
    assert.ok(!fs.existsSync(at('modrinth-pack-staging')), 'no half download is left behind')

    const file = path => ({ rawModule: { artifact: { path } }, subModules: [] })
    assert.deepStrictEqual([...packs.shippedFiles([{ ...file(), subModules: [file('shaderpacks/A.zip')] }])], ['shaderpacks/A.zip'])

    // Only the newest copy of a pack you have is offered an update.
    const was = (id, date) => ({ id, project_id: 'P1', version_type: 'release', date_published: date })
    const current = { a: was('1', '2025-01-01'), b: was('2', '2025-06-01') }
    const items = [{ sha1: 'a' }, { sha1: 'b' }, { sha1: 'unknown' }]
    const newer = was('3', '2026-01-01')
    const answers = { current, releases: { a: newer, b: newer }, latest: {} }
    assert.deepStrictEqual(packs.planPackUpdates(items, answers).map(u => u.item.sha1), ['b'])
    assert.deepStrictEqual(packs.planPackUpdates(items, { current, releases: { a: was('2', '2025-06-01') }, latest: {} }), [])

    // Only a zip the distribution brought is hidden by a newer copy, never one the player added.
    const copy = (key, shipped, date, project = 'p') => ({ key, shipped, current: { project_id: project, date_published: date } })
    const copies = [copy('old', true, '2025-01-01'), copy('mine', false, '2025-02-01'), copy('new', false, '2025-06-01'),
        copy('alone', true, '2025-01-01', 'q'), { key: 'unknown', shipped: true }]
    assert.deepStrictEqual([...packs.supersededPacks(copies)], ['old'])
}

async function pins(){
    const chosen = [{ name: 'Sodium', current: { id: 'old', project_id: 'S', date_published: '2026-01-01' } }]
    const fake = { version: async id => ({ date_published: id === 'newer' ? '2026-02-01' : '2025-01-01' }) }
    const pinned = id => ({ dependencies: [{ dependency_type: 'required', project_id: 'S', version_id: id }] })
    assert.deepStrictEqual(await store.builtFor(fake, pinned('newer'), chosen), [{ project: 'S', name: 'Sodium', date: '2026-02-01' }])
    for(const id of ['old', 'older', null]) assert.deepStrictEqual(await store.builtFor(fake, pinned(id), chosen), [])
}

// What did not fit is not offered again until something that decides it changes.
function holds(dir){
    const item = (key, current, update) => ({ key, enabled: true, current: { id: current, project_id: `P-${key}` }, update: update && { id: update } })
    const before = [item('sodium', 's1', 's3'), item('iris', 'i1', 'i2')]
    const after = [item('sodium', 's2', 's3'), item('iris', 'i2', null)]
    const loader = { fabricloader: '0.19.3' }
    store.hold(dir, before, loader, { 'P-sodium': { newest: 's3', at: 's2', reason: 'breaks' } })
    const held = (items, environment = loader) => [...store.heldUpdates(dir, items, environment).keys()]
    assert.deepStrictEqual(held(after), ['sodium'])
    assert.deepStrictEqual(held([item('sodium', 's1', 's3'), after[1]]), [], 'a reverted mod is offered again')
    assert.deepStrictEqual(held(after, { fabricloader: '0.20.1' }), [], 'another loader')
    assert.deepStrictEqual(held([after[0], item('iris', 'i2', 'i3')]), [], 'a new release of another mod')
    assert.deepStrictEqual(held([after[0], { ...after[1], enabled: false }]), [], 'another mod switched off')
    assert.deepStrictEqual(store.load(dir).overrides, {})
}

// A loader from Fabric replaces the pack's only when all of it arrived as published.
async function fabric(dir){
    const loader = require('../app/assets/js/fabricloader')
    const instanceDir = path.join(dir, 'instance'), libraryDir = path.join(dir, 'libraries')
    const sha1 = data => require('crypto').createHash('sha1').update(data).digest('hex')
    const jars = { 'net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar': 'loader', 'org/ow2/asm/asm/9.10.1/asm-9.10.1.jar': 'asm' }
    const maven = 'https://maven.fabricmc.net/'
    const profile = {
        id: 'fabric-loader-0.20.1-26.2', mainClass: 'net.fabricmc.loader.impl.launch.knot.KnotClient',
        arguments: { game: [], jvm: ['-XX:+UnlockDiagnosticVMOptions', '-XX:-UseBASE64Intrinsics', '-DFabricMcEmu= net.minecraft.client.main.Main '] },
        libraries: [{ name: 'org.ow2.asm:asm:9.10.1', url: maven, sha1: sha1('asm') }, { name: 'net.fabricmc:fabric-loader:0.20.1', url: maven }]
    }
    const served = (change = {}, damaged = false) => loader.createClient({ userAgent: 'test', request: async url => {
        const file = url.href.slice(maven.length)
        let body = null
        if(url.host === 'meta.fabricmc.net'){
            body = url.pathname.endsWith('/json') ? JSON.stringify({ ...profile, ...change })
                : JSON.stringify([{ loader: { version: '0.21.0-beta', stable: false } }, { loader: { version: '0.20.1', stable: true } }])
        } else if(file.endsWith('.sha1')) body = sha1(jars[file.slice(0, -5)])
        else if(jars[file]) body = damaged ? 'other bytes' : jars[file]
        return Object.assign(require('stream').Readable.from([Buffer.from(body ?? '')]), { statusCode: body === null ? 404 : 200 })
    } })
    const install = client => client.install({ instanceDir, libraryDir, gameVersion: '26.2', version: '0.20.1' })
    const active = (game = '26.2', pack = '0.19.3') => loader.active(instanceDir, libraryDir, game, pack)

    assert.strictEqual(await served().latest('26.2'), '0.20.1', 'stable only')
    const cut = async () => Object.assign(Readable.from((async function*(){ yield Buffer.from('['); throw new Error('ECONNRESET') })()), { statusCode: 200 })
    for(const request of [async () => { throw new Error('ENOTFOUND') }, cut]){
        await rejects(loader.createClient({ userAgent: 'test', request }).latest('26.2'), 'offline')
    }
    await assert.rejects(install(served({}, true)), /damaged/)
    await assert.rejects(install(served({ arguments: { jvm: ['-XX:OnError=open .'] } })), /not expected/)
    await assert.rejects(install(served({ arguments: { jvm: ['-javaagent:x.jar'] } })), /not expected/)
    await assert.rejects(install(served({ libraries: [{ name: 'a:..:1', url: maven }, profile.libraries[1]] })), /not expected/)
    await assert.rejects(install(served({ libraries: [{ ...profile.libraries[1], url: 'https://example.com/' }] })), /not expected/)
    assert.strictEqual(active(), null, 'a failed install changes nothing')

    await install(served())
    assert.strictEqual(active().version, '0.20.1')
    assert.strictEqual(active().manifest.mainClass, profile.mainClass)
    assert.deepStrictEqual(Object.keys(loader.classpath(active(), libraryDir)), ['org.ow2.asm:asm', 'net.fabricmc:fabric-loader'])
    assert.strictEqual(active('26.2', '0.20.1'), null, 'the pack caught up')
    assert.strictEqual(active('1.21.7'), null)
    fs.removeSync(path.join(libraryDir, 'org'))
    assert.strictEqual(active(), null, 'a missing library')
    await install(served())
    await loader.revert(instanceDir)
    assert.strictEqual(active(), null)
}

// The newest of several mods do not load together. Each should still get as far as it can.
async function fallback(){
    const day = n => `2026-0${n}-01`
    const list = ['1', '2', '3', '4'].map((n, i) => ({ id: n, version_type: i === 2 ? 'beta' : 'release', date_published: day(i + 1) }))
    const older = current => store.olderVersions(list, { ...list[current], version_type: 'release' }, list[3]).map(v => v.id)
    assert.deepStrictEqual(older(0), ['2'], 'older than the newest, newer than installed, releases only')
    assert.deepStrictEqual(older(1), [])

    const meta = (id, version, extra = {}) => ({ id, name: id, version, provides: [], environment: '*', depends: {}, breaks: {}, bundled: [], ...extra })
    const items = [['iris', '1.11.2', { depends: { sodium: '0.9.x' } }], ['sodium', '0.9.1'], ['options', '1', { depends: { sodium: '>=0.9.1' } }],
        ['kotlin', '1'], ['extra', '1']].map(([key, version, extra]) => ({ key, name: key, enabled: true, meta: meta(key, version, extra) }))
    const builds = new Map()
    const build = (key, version, date, extra, builtFor = []) => {
        const v = { id: `${key}-${version}`, project_id: key, date_published: day(date), dependencies: [] }
        builds.set(v.id, { files: [{ version: v, path: v.id, meta: meta(key, version, extra) }], builtFor })
        return v
    }
    const forNewerSodium = [{ project: 'sodium', name: 'sodium', date: day(3) }]
    const newLoader = { depends: { fabricloader: '>=0.19.5' } }
    const newest = {
        iris: build('iris', '1.11.4', 4, { depends: { sodium: '0.9.x' } }, forNewerSodium),
        sodium: build('sodium', '0.9.4', 6, { breaks: { iris: '<=1.11.4' } }),
        options: build('options', '2.2.9', 6, { depends: { sodium: '=0.9.4' } }),
        kotlin: build('kotlin', '2.0.0', 6, newLoader),
        extra: build('extra', '9.0.0', 6, newLoader)
    }
    const back = {
        iris: [build('iris', '1.11.3', 2, { depends: { sodium: '0.9.x' } })],
        sodium: [build('sodium', '0.9.2', 3, {})],
        options: [build('options', '2.2.7', 5, { depends: { sodium: '=0.9.4' } }), build('options', '2.2.4', 3, { depends: { sodium: '>=0.9.2' } })],
        kotlin: [build('kotlin', '1.5.0', 5, newLoader), build('kotlin', '1.2.0', 4, {})],
        extra: []
    }
    const fit = async fallbacks => {
        const tried = []
        const result = await store.fitUpdates(items, items.map(item => ({ item, version: newest[item.key] })), { minecraft: '26.2', fabricloader: '0.19.3' }, {
            prepare: async (item, version) => { tried.push(version.id); return builds.get(version.id) },
            older: async item => [...fallbacks[item.key]]
        })
        const partial = result.partial.map(p => `${p.version.id} ${p.problem.kind}`)
        return { got: result.ok.map(e => e.version.id).sort(), left: result.blocked.map(b => `${b.item.key} ${b.problem.kind}`), partial, tried }
    }
    const best = await fit(back)
    assert.deepStrictEqual(best.got, ['iris-1.11.4', 'kotlin-1.2.0', 'options-2.2.4', 'sodium-0.9.2'])
    assert.deepStrictEqual(best.left, ['extra depends'])
    assert.deepStrictEqual(best.partial, ['sodium-0.9.2 breaks', 'options-2.2.4 depends', 'kotlin-1.2.0 depends'])
    assert.ok(!best.tried.includes('iris-1.11.3'), 'one that only waits keeps its version')
    // With no Sodium to move to, the one waiting for it steps back instead.
    const stuck = await fit({ ...back, sodium: [] })
    assert.deepStrictEqual(stuck.got, ['iris-1.11.3', 'kotlin-1.2.0'])
    assert.deepStrictEqual(stuck.left, ['sodium breaks', 'options depends', 'extra depends'])
}

async function moving(dir){
    assert.deepStrictEqual(['26.4.2', '26.4.1', '26.4', '1.21.4'].map(store.beforeHotfix), [['26.4', '26.4.1'], ['26.4'], [], []])

    const at = (id, type = 'release') => ({ id, project_id: id[0], version_type: type })
    const items = ['build', 'same', 'onlyBeta', 'gone', 'mine', 'old', 'there', 'twin'].map(sha1 => ({ sha1, path: path.join(dir, `${sha1}.jar`) }))
    const { moves, dropped } = store.planMove(items, {
        current: { build: at('a1'), same: at('b1'), onlyBeta: at('c1'), gone: at('d1'), there: at('e1'), twin: at('a0') },
        releases: { build: at('a2'), same: at('b1'), there: at('e2'), twin: at('a2') },
        latest: { build: at('a3', 'beta'), same: at('b1'), onlyBeta: at('c2', 'beta'), there: at('e2'), twin: at('a3', 'beta') }
    }, { taken: new Set(['e']), runsHere: item => item.sha1 === 'mine' })
    assert.deepStrictEqual(moves.map(m => [m.item.sha1, m.version.id, Boolean(m.version.file)]), [
        ['build', 'a2', false], ['same', 'b1', true], ['onlyBeta', 'c2', false], ['mine', items[4].path, true]
    ], 'a build for the new Minecraft, or the same file where that is the one')
    assert.deepStrictEqual(dropped.map(d => [d.item.sha1, d.known]), [['gone', true], ['old', false]])

    // Committing moves files, the version they came from must keep its own.
    fs.outputFileSync(items[4].path, 'jar')
    const to = path.join(dir, 'to')
    const staged = await store.stage(null, to, [{ version: moves[3].version }])
    await store.commit(to, staged, { modsDir: path.join(to, 'mods') })
    assert.strictEqual(fs.readFileSync(path.join(to, 'mods', 'mine.jar'), 'utf8'), 'jar')
    assert.ok(fs.existsSync(items[4].path), 'the original stays')
}

async function main(){
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'modrinth-check-'))
    try {
        await client()
        await pins()
        await fallback()
        await moving(path.join(dir, 'moving'))
        holds(path.join(dir, 'holds'))
        await fabric(path.join(dir, 'fabric'))
        await downloads(dir)
        ranges()
        fixes()
        await disk(dir)
        await icons(dir)
        await planning()
        await blocking()
        await distributionCheck(dir)
        await packFiles(dir)
        console.log('Modrinth checks passed.')
    } finally {
        await fs.remove(dir)
    }
}

main().catch(err => {
    console.error(err)
    process.exit(1)
})
