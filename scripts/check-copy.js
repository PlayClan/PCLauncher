// Self check of copying settings, the shader choice and the running game record: node scripts/check-copy.js
const assert = require('assert')
const { spawn } = require('child_process')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const vm = require('vm')
const zlib = require('zlib')
const Module = require('module')
const AdmZip = require('adm-zip')

const load = Module._load
Module._load = function(request, ...rest){
    return request === 'electron' ? {} : load.call(this, request, ...rest)
}

const assets = path.join(__dirname, '..', 'app', 'assets', 'js')
const util = require(path.join(assets, 'dropinmodutil'))
const packs = require(path.join(assets, 'packstore'))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-copy-'))
const at = (...parts) => path.join(tmp, ...parts)
const version = (dir, ...shipped) => ({ dir: at(dir), fabric: true, shipped: new Set(shipped) })
const CONFIG = path.join('config', 'iris.properties')

const checks = {
    async 'shader names as Java writes them'(){
        // The right side is what java.util.Properties.store writes.
        const names = {
            '\u00a7lLITE 4.8!.zip': '\\u00A7lLITE 4.8\\!.zip',
            '\u00c1rny\u00e9k \u0151.zip': '\\u00C1rny\\u00E9k \\u0151.zip',
            'a=b:c#d.zip': 'a\\=b\\:c\\#d.zip',
            ' $& x.zip': '\\ $& x.zip',
            'Plain_r5.zip': 'Plain_r5.zip'
        }
        for(const [name, stored] of Object.entries(names)){
            // The \xe9 byte is another option's, which must survive.
            const before = Buffer.from(`other=\xe9\nshaderPack=${stored}\r\nenableShaders=true\n`, 'latin1')
            fs.outputFileSync(at('names', CONFIG), before)
            assert.strictEqual(util.getEnabledShaderpack(at('names'), true), name)
            util.setEnabledShaderpack(at('names'), 'X.zip', true)
            util.setEnabledShaderpack(at('names'), name, true)
            assert.deepStrictEqual(fs.readFileSync(at('names', CONFIG)), before)

            // An update moves the choice to the new file.
            fs.outputFileSync(at('names', 'shaderpacks', name), 'old')
            fs.outputFileSync(at('names', 'shaderpacks', `2${name}`), 'new')
            await packs.install(null, at('names'), 'shader', {}, { shipped: new Set(), replaces: name, existing: `2${name}`, trash: async file => { await fs.remove(file); return true } })
            assert.strictEqual(util.getEnabledShaderpack(at('names'), true), `2${name}`)
        }
    },

    async 'a shipped shader is chosen before it is downloaded'(){
        fs.outputFileSync(at('ship', 'options.txt'), 'a:1\n')
        fs.outputFileSync(at('ship', CONFIG), 'shaderPack=x.zip\nenableShaders=true\n')
        await util.bringOver(version('ship', 'shaderpacks/x.zip'), version('ship-to', 'shaderpacks/x.zip'), true)
        assert.strictEqual(util.getEnabledShaderpack(at('ship-to'), true), 'x.zip')
        await util.bringOver(version('ship', 'shaderpacks/x.zip'), version('ship-not'), true)
        assert.strictEqual(util.getEnabledShaderpack(at('ship-not'), true), 'OFF')
    },

    async 'a failed copy leaves no staging folder'(){
        // The options are a folder and a world links to nothing, so both copies fail.
        fs.outputFileSync(at('bad', 'options.txt', 'x'), '')
        await assert.rejects(util.copyGameSettings(version('bad'), version('bad-to')))
        assert(!fs.existsSync(at('bad-to', '.copying')))
        fs.ensureDirSync(at('worlds', 'saves'))
        fs.symlinkSync(at('nowhere'), at('worlds', 'saves', 'gone'))
        await assert.rejects(util.bringOver(version('worlds'), version('worlds-to')))
        assert(!fs.existsSync(at('worlds-to', '.copying')))
    },

    async 'options come back after a start without mods'(){
        const dir = at('safe')
        const read = () => fs.readFileSync(path.join(dir, 'options.txt'), 'utf8')
        fs.ensureDirSync(dir)
        util.setOptionsAside(dir)
        util.bringOptionsBack(dir)
        assert.deepStrictEqual(fs.readdirSync(dir), [], 'nothing to keep')
        fs.writeFileSync(path.join(dir, 'options.txt'), 'key_mod:a')
        util.setOptionsAside(dir)
        fs.writeFileSync(path.join(dir, 'options.txt'), 'plain')
        // The launcher closed before they came back, and the next start is one without mods too.
        util.setOptionsAside(dir)
        util.bringOptionsBack(dir)
        assert.strictEqual(read(), 'key_mod:a')
        assert.deepStrictEqual(fs.readdirSync(dir), ['options.txt'])
    },

    async 'worlds are backed up when the mods change'(){
        const dir = at('auto')
        const save = (world, data) => fs.outputFileSync(path.join(dir, 'saves', world, 'level.dat'), data)
        const names = () => fs.readdirSync(path.join(dir, 'backups')).sort()
        assert.strictEqual(await util.needsBackup(dir, ['a']), false, 'no worlds')
        save('One', '1')
        assert.strictEqual(await util.needsBackup(dir, ['a']), true, 'never started by this launcher')
        util.recordSetup(dir, ['a'])
        assert.strictEqual(await util.needsBackup(dir, ['a']), false, 'same mods')
        assert.strictEqual(await util.needsBackup(dir, ['a', 'b']), true)
        assert.strictEqual(await util.needsBackup(dir, []), true, 'a mod went away')

        // A backup the player made, one the launcher did not finish, and something that is not ours.
        for(const name of ['2020-01-01_10-00-00', '2020-01-02_10-00-00_auto.partial', 'mine_auto']) fs.outputFileSync(path.join(dir, 'backups', name, 'One', 'level.dat'), 'old')
        for(const day of ['02', '03', '04']) fs.outputFileSync(path.join(dir, 'backups', `2020-01-${day}_10-00-00_auto`, 'One', 'level.dat'), 'old')
        const { statfs } = fs.promises
        fs.promises.statfs = async () => ({ bavail: 6e9, bsize: 1 })
        await util.autoBackupWorlds(dir).finally(() => fs.promises.statfs = statfs)
        const [made, ...rest] = await util.listBackups(dir)
        assert.deepStrictEqual([made.auto, made.worlds], [true, ['One']])
        assert.deepStrictEqual(rest.map(backup => backup.name), ['2020-01-04_10-00-00_auto', '2020-01-03_10-00-00_auto', '2020-01-01_10-00-00'])
        assert.deepStrictEqual(names().filter(name => name.includes('partial') || name === 'mine_auto'), ['mine_auto'])

        // Trying mods without opening a world must not push the older backups out.
        assert.strictEqual(await util.needsBackup(dir, ['b']), false, 'this very world is saved')
        save('Two', '1')
        assert.strictEqual(await util.needsBackup(dir, ['b']), true, 'a new world')
        fs.removeSync(path.join(dir, 'saves', 'Two'))
        save('One', '2')
        assert.strictEqual(await util.needsBackup(dir, ['b']), true, 'played since')
        assert.strictEqual(await util.restoreWorld(dir, made.name, 'One'), 'One (2)')
    },

    async 'an automatic backup leaves 5 GB free'(){
        const dir = at('full')
        fs.outputFileSync(path.join(dir, 'saves', 'One', 'level.dat'), 'x'.repeat(1000))
        const half = path.join(dir, 'backups', '2020-01-02_10-00-00_auto.partial')
        fs.ensureDirSync(half)
        const { statfs, copyFile } = fs.promises
        const drive = free => fs.promises.statfs = async () => ({ bavail: free / 1000, bsize: 1000 })
        const left = () => fs.readdirSync(path.join(dir, 'backups'))
        try {
            // A drive where a copy takes its full size.
            fs.promises.copyFile = async () => { throw new Error('ENOTSUP') }
            drive(5e9)
            await assert.rejects(util.autoBackupWorlds(dir), err => err.space.needed === 5e9 + 1000 && err.space.free === 5e9)
            assert.deepStrictEqual(left(), [], 'no copy, and the unfinished one is gone')
            drive(5e9 + 1000)
            await util.autoBackupWorlds(dir)
            assert.strictEqual(left().length, 1)
            // One where it takes none.
            fs.promises.copyFile = async () => {}
            fs.emptyDirSync(path.join(dir, 'backups'))
            drive(5e9)
            await util.autoBackupWorlds(dir)
            assert.strictEqual(left().length, 1)
            drive(5e9 - 1000)
            await assert.rejects(util.autoBackupWorlds(dir), err => err.space.needed === 5e9)
        } finally {
            Object.assign(fs.promises, { statfs, copyFile })
        }
    },

    async 'the last played world'(){
        const text = value => Buffer.concat([Buffer.from([0, Buffer.byteLength(value)]), Buffer.from(value)])
        const world = (folder, played, name) => {
            const time = Buffer.alloc(8)
            time.writeBigInt64BE(BigInt(played))
            fs.outputFileSync(at('played', 'saves', folder, 'level.dat'), zlib.gzipSync(Buffer.concat([
                Buffer.from([10, 0, 0, 10]), text('Data'),
                Buffer.from([4]), text('LastPlayed'), time,
                ...(name ? [Buffer.from([8]), text('LevelName'), text(name)] : []), Buffer.from([0, 0])
            ])))
        }
        assert.strictEqual(await util.lastWorld(at('played')), null, 'no worlds')
        fs.outputFileSync(at('played', 'saves', 'Broken', 'level.dat'), 'nope')
        fs.outputFileSync(at('played', 'saves', 'Empty', 'level.dat'), zlib.gzipSync(''))
        assert.strictEqual(await util.lastWorld(at('played')), null, 'none that can be read')
        world('New World (1)', 1800000000000, '\u00daj vil\u00e1g \u0151')
        // Copied last, played before.
        world('Old', 1700000000000, 'Old')
        assert.deepStrictEqual(await util.lastWorld(at('played')), { folder: 'New World (1)', name: '\u00daj vil\u00e1g \u0151' })
        world('Nameless', 1900000000000)
        assert.deepStrictEqual(await util.lastWorld(at('played')), { folder: 'Nameless', name: 'Nameless' })
        fs.writeFileSync(at('played', 'saves', 'Old', 'icon.png'), 'png')
        const listed = await util.listWorlds(at('played'))
        assert.deepStrictEqual(listed.map(({ folder, played, icon }) => [folder, played, icon]), [
            ['Nameless', 1900000000000, null], ['New World (1)', 1800000000000, null], ['Old', 1700000000000, 'data:image/png;base64,cG5n'],
            ['Broken', 0, null], ['Empty', 0, null]
        ])
        assert.deepStrictEqual(await util.listWorlds(at('nowhere')), [])
    },

    async 'one world is backed up without the others'(){
        const dir = at('single')
        for(const world of ['One', 'Two']) fs.outputFileSync(path.join(dir, 'saves', world, 'region', 'r.mca'), world)
        for(const world of ['One', 'Two']) fs.outputFileSync(path.join(dir, 'saves', world, 'level.dat'), world)
        fs.outputFileSync(path.join(dir, 'backups', '2020-01-01_10-00-00', 'Two', 'level.dat'), 'old')
        const made = path.basename(await util.backupWorlds(dir, { world: 'Two' }))
        const [newest] = await util.listBackups(dir)
        assert.deepStrictEqual([newest.name, newest.worlds, newest.size], [made, ['Two'], 6])
        assert.deepStrictEqual((await util.listWorlds(dir)).map(({ folder, backups }) => [folder, backups]), [['One', []], ['Two', [made, '2020-01-01_10-00-00']]])
        // One is in no backup, so a start with other mods still makes one.
        assert.strictEqual(await util.needsBackup(dir, ['a']), true)
    },

    async 'backups of one world do not push out those of another'(){
        const backup = (name, worlds, auto = false) => ({ name, worlds, auto })
        const cleared = (...backups) => util.backupsToClear(backups, 2).map(({ name }) => name)
        assert.deepStrictEqual(cleared(backup('5', ['A']), backup('4', ['A']), backup('3', ['A']), backup('2', ['A', 'B']), backup('1', ['A', 'B']), backup('0', ['A', 'B'])), ['3', '0'])
        assert.deepStrictEqual(cleared(backup('3', ['A'], true), backup('2', ['A']), backup('1', ['A']), backup('0', ['A'], true)), [], 'automatic ones do not count')
    },

    async 'a downloaded map lands beside the worlds'(){
        const text = value => [0, Buffer.byteLength(value), ...Buffer.from(value)]
        const tag = (type, name, ...value) => [type, ...text(name), ...value]
        const level = (name, minecraft) => zlib.gzipSync(Buffer.from([10, 0, 0, ...tag(10, 'Data'),
            ...(minecraft ? [...tag(10, 'Version'), ...tag(8, 'Name', ...text(minecraft)), 0] : []), ...tag(8, 'LevelName', ...text(name)), 0, 0]))
        // Odd names are patched in after, since the zip writer cleans them.
        const zip = (file, entries) => {
            const made = new AdmZip()
            const names = Object.keys(entries)
            names.forEach((name, i) => made.addFile(`${i}`.padEnd(name.length, '#'), Buffer.from(entries[name])))
            let bytes = made.toBuffer().toString('latin1')
            names.forEach((name, i) => bytes = bytes.replaceAll(`${i}`.padEnd(name.length, '#'), name))
            fs.outputFileSync(at('maps', file), bytes, 'latin1')
            return at('maps', file)
        }
        const game = at('mapped')
        const inSaves = (...parts) => fs.readFileSync(path.join(game, 'saves', ...parts), 'utf8')
        const add = async source => util.addWorlds(game, await util.findWorlds(source))

        // As map makers pack them, with other files around and a Mac's extra ones.
        const nested = zip('Nested.zip', { 'Map/readme.txt': 'r', 'Map/saves/Castle/level.dat': level('\u00a76\u00a7lCastle', '1.20.1'), 'Map/saves/Castle/region/r.0.0.mca': 'blocks',
            'Map/saves/Castle/old/level.dat': level('Older'), '__MACOSX/Map/saves/Castle/level.dat': 'x' })
        const [{ title, minecraft, folder, size }, ...others] = await util.findWorlds(nested)
        assert.deepStrictEqual([title, minecraft, folder, others], ['Castle', '1.20.1', 'Castle', []])
        assert(size > 6)
        assert.deepStrictEqual(await add(nested), ['Castle'])
        assert.strictEqual(inSaves('Castle', 'region', 'r.0.0.mca'), 'blocks')
        assert.deepStrictEqual(fs.readdirSync(path.join(game, 'saves', 'Castle')).sort(), ['level.dat', 'old', 'region'])
        // Again: nothing is replaced.
        fs.writeFileSync(path.join(game, 'saves', 'Castle', 'region', 'r.0.0.mca'), 'played')
        assert.deepStrictEqual(await add(nested), ['Castle (2)'])
        assert.strictEqual(inSaves('Castle', 'region', 'r.0.0.mca'), 'played')

        assert.deepStrictEqual(await add(zip('..Sky  Block.ZIP', { 'level.dat': level('Sky'), 'data/a.dat': 'a' })), ['Sky  Block'])
        assert.deepStrictEqual(await add(zip('win.zip', { 'Win\\level.dat': level('Win'), 'Win\\data\\a.dat': 'win' })), ['Win'])
        assert.strictEqual(inSaves('Win', 'data', 'a.dat'), 'win')
        assert.deepStrictEqual(await add(zip('two.zip', { 'A/level.dat': level('A'), 'B/level.dat': level('B') })), ['A', 'B'])

        // Safari unpacks downloads by itself. A link in one must not bring in other files.
        fs.outputFileSync(at('unpacked', 'Folder map', 'level.dat'), level('Folder', '26.2'))
        fs.outputFileSync(at('secret.txt'), 'secret')
        fs.symlinkSync(at('secret.txt'), at('unpacked', 'Folder map', 'link.txt'))
        assert.deepStrictEqual(await add(at('unpacked')), ['Folder map'])
        assert.deepStrictEqual(fs.readdirSync(path.join(game, 'saves', 'Folder map')), ['level.dat'])
        assert(fs.existsSync(at('unpacked', 'Folder map', 'level.dat')), 'the download stays')

        // Neither a pack nor a Bedrock world is one.
        assert.deepStrictEqual(await util.findWorlds(zip('pack.zip', { 'pack.mcmeta': '{}' })), [])
        assert.deepStrictEqual(await util.findWorlds(zip('bedrock.zip', { 'level.dat': '\n\0\0\0', 'db/CURRENT': 'x' })), [])
        await assert.rejects(util.findWorlds(at('secret.txt')))
        for(const bad of ['W/../../out.txt', 'W/C:/out.txt', 'W/\\..\\out.txt']){
            await assert.rejects(util.findWorlds(zip('bad.zip', { 'W/level.dat': level('W'), [bad]: 'x' })), { code: 'unsafePath' }, bad)
        }

        // What fails leaves the worlds as they were.
        const before = fs.readdirSync(path.join(game, 'saves'))
        const worlds = await util.findWorlds(nested)
        await assert.rejects(util.addWorlds(game, [{ ...worlds[0], size: 1e18 }]), err => err.space.needed === 1e18)
        await assert.rejects(util.addWorlds(game, [worlds[0], { ...worlds[0], files: [{ ...worlds[0].files[0], size: 1 }] }]))
        assert.deepStrictEqual(fs.readdirSync(path.join(game, 'saves')), before)
        assert.deepStrictEqual(fs.readdirSync(game), ['saves'])
    },

    async 'a game from an earlier launcher run is found'(){
        const dir = at('version-under-test')
        fs.ensureDirSync(dir)
        assert.strictEqual(util.isGameAlive(dir), false)
        assert.strictEqual(util.isGameAlive(at('missing')), false)

        const java = at('java')
        fs.symlinkSync(process.execPath, java)
        const start = async (command, ...args) => {
            const child = spawn(command, ['-e', 'setInterval(() => {}, 1000)', '--', ...args])
            await new Promise(resolve => child.once('spawn', resolve))
            return child
        }
        const stop = child => new Promise(resolve => { child.once('close', () => setTimeout(resolve, 200)); child.kill() })
        // The game's command names its folder, as --gameDir does.
        const [first, second, other, otherJava] = await Promise.all([start(java, dir), start(java, dir), start(process.execPath, dir), start(java)])
        try {
            const played = []
            util.recordGame(dir, first, seconds => played.push(Math.round(seconds)))
            util.recordGame(dir, second)
            assert.strictEqual(util.isGameAlive(dir), true)
            // The first one started an hour ago.
            const hourAgo = Date.now() / 1000 - 3600
            fs.utimesSync(path.join(dir, `.running-${first.pid}`), hourAgo, hourAgo)
            await stop(second)
            assert.strictEqual(util.isGameAlive(dir), true, 'the first game still runs')
            assert.strictEqual(util.takePlayTime(dir), 0, 'a running game is not over')

            const [record] = fs.readdirSync(dir)
            // Closed while the launcher was off: from the note to the last line of the log.
            fs.outputFileSync(path.join(dir, 'logs', 'latest.log'), '')
            fs.utimesSync(path.join(dir, 'logs', 'latest.log'), 601, 601)
            fs.utimesSync(path.join(dir, record), 1, 1)
            assert.strictEqual(util.isGameAlive(dir), false, 'recorded before the machine started')
            assert.strictEqual(util.takePlayTime(dir), 600)
            assert.strictEqual(util.takePlayTime(dir), 0, 'counted once')
            util.recordGame(dir, first, seconds => played.push(Math.round(seconds)))
            fs.utimesSync(path.join(dir, `.running-${first.pid}`), hourAgo, hourAgo)
            await stop(first)
            assert.deepStrictEqual(played.filter(Boolean).map(seconds => Math.round(seconds / 60)), [60])
            assert.deepStrictEqual(fs.readdirSync(dir), ['logs'])
            assert.strictEqual(util.takePlayTime(at('missing')), 0)

            // The game closed after the launcher did, and its number went to another program.
            fs.writeFileSync(path.join(dir, record.replace(first.pid, other.pid)), '')
            assert.strictEqual(util.isGameAlive(dir), false, 'not a game')
            if(process.platform !== 'win32'){
                fs.writeFileSync(path.join(dir, record.replace(first.pid, otherJava.pid)), '')
                assert.strictEqual(util.isGameAlive(dir), false, 'another Java program')
            }
        } finally {
            [first, second, other, otherJava].forEach(child => child.kill())
        }
    },

    async 'a folder of another launcher is understood'(){
        const root = path.join(tmp, 'others')
        const put = (file, text = 'x') => fs.outputFileSync(path.join(root, file), text)
        put('prism/instance.cfg')
        put('prism/.minecraft/screenshots/a.png')
        put('packs/resourcepacks/p.zip')
        put('nothing/notes.txt')
        put('nothing/screenshots/.DS_Store')
        assert.strictEqual(await util.findGameFolder(path.join(root, 'prism')), path.join(root, 'prism', '.minecraft'))
        assert.strictEqual(await util.findGameFolder(path.join(root, 'packs')), path.join(root, 'packs'))
        assert.strictEqual(await util.findGameFolder(path.join(root, 'nothing')), null)

        // Without options of its own, a folder still gives its packs and leaves the player's options alone.
        const version = name => ({ dir: path.join(root, name), fabric: false, shipped: new Set() })
        put('mine/options.txt', 'fov:1')
        await util.bringOver(version('packs'), version('mine'), true)
        assert.strictEqual(fs.readFileSync(path.join(root, 'mine', 'options.txt'), 'utf8'), 'fov:1')
        assert.deepStrictEqual(fs.readdirSync(path.join(root, 'mine')).sort(), ['options.txt', 'resourcepacks'])
        assert.deepStrictEqual(fs.readdirSync(path.join(root, 'packs')), ['resourcepacks'])
    },

    async 'screenshots are listed with the date the game gave them'(){
        const put = name => fs.outputFileSync(at('shots', 'screenshots', name), 'x')
        for(const name of ['2024-03-01_12.30.05.png', '2024-03-01_12.30.05_1.png', 'mine.JPG', '.hidden.png', 'notes.txt', '2024-99-99_99.99.99.png']) put(name)
        fs.ensureDirSync(at('shots', 'screenshots', 'folder.png'))
        const shots = await util.listScreenshots(at('shots'))
        assert.deepStrictEqual(shots.map(({ name }) => name).sort(), ['2024-03-01_12.30.05.png', '2024-03-01_12.30.05_1.png', '2024-99-99_99.99.99.png', 'mine.JPG'])
        const dates = Object.fromEntries(shots.map(({ name, at }) => [name, new Date(at).getFullYear()]))
        assert.strictEqual(dates['2024-03-01_12.30.05_1.png'], 2024)
        assert.strictEqual(dates['2024-99-99_99.99.99.png'], new Date().getFullYear())
        assert.deepStrictEqual(await util.listScreenshots(at('never-played')), [])
    },

    async 'an empty game size is not saved'(){
        const source = fs.readFileSync(path.join(assets, 'scripts', 'settings.js'), 'utf8')
        const [save] = /^function saveSettingsValues\(\)\{[^]*?^\}/m.exec(source)
        const saved = []
        const field = value => ({ tagName: 'INPUT', type: 'number', value, getAttribute: () => 'GameWidth', hasAttribute: () => false })
        const run = value => vm.runInNewContext(`${save}\nsaveSettingsValues()`, {
            document: { getElementById: () => ({ querySelectorAll: () => [field(value)] }) },
            ConfigManager: { validateGameWidth: v => Number.parseInt(v) >= 0, setGameWidth: v => saved.push(v) }
        })
        run('')
        run('1280')
        assert.deepStrictEqual(saved, ['1280'])
    }
}

;(async () => {
    for(const [name, check] of Object.entries(checks)){
        try {
            await check()
        } catch(err) {
            process.exitCode = 1
            console.error(`FAILED: ${name}\n${err.message}\n`)
        }
    }
    fs.removeSync(tmp)
    if(!process.exitCode) console.log('Copy checks passed.')
})()
