// Self check of the modpack installer, without the network: node scripts/check-packinstall.js
const assert = require('assert')
const crypto = require('crypto')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const { Readable } = require('stream')
const AdmZip = require('adm-zip')

const { read, unchecked } = require('../app/assets/js/mrpack')
const { install, update } = require('../app/assets/js/packinstall')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-packinstall-'))
const instancesDir = path.join(tmp, 'instances')
const file = path.join(tmp, 'pack.mrpack')
const CDN = 'https://cdn.modrinth.com/'
const sha512 = text => crypto.createHash('sha512').update(text).digest('hex')

const answer = (statusCode, body = '', headers = {}) => Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers })
/** A web with one answer, or a list of answers in turn, for each address. */
function web(pages){
    const asked = []
    return Object.assign(async url => {
        asked.push(String(url))
        const page = pages[url]
        const next = Array.isArray(page) ? page.shift() : page
        if(next instanceof Error) throw next
        return typeof next === 'function' ? next() : next ?? answer(404)
    }, { asked })
}

async function pack(files, entries = {}){
    const zip = new AdmZip()
    zip.addFile('modrinth.index.json', Buffer.from(JSON.stringify({
        formatVersion: 1, game: 'minecraft', versionId: '1', name: 'Pack', dependencies: { minecraft: '1.21.4' },
        files: files.map(({ name, body = name, urls = [CDN + name], ...rest }) => ({ path: name, hashes: { sha512: sha512(body) }, downloads: urls, fileSize: body.length, ...rest }))
    })))
    for(const [name, body] of Object.entries(entries)) zip.addFile(name, Buffer.from(body))
    fs.writeFileSync(file, zip.toBuffer())
    return read(file)
}

const run = (content, pages, options = {}) => install({
    file, pack: content, instancesDir, id: 'custom-a', userAgent: 'check', signal: new AbortController().signal, request: web(pages), ...options
})
const text = name => fs.readFileSync(path.join(instancesDir, 'custom-a', name), 'utf8')
/** Fails with this code and leaves only what was there before. */
async function leavesNothing(expected, content, pages, options){
    await assert.rejects(run(content, pages, options), expected)
    assert.deepStrictEqual(fs.readdirSync(instancesDir), ['custom-other'])
}

/** Everything in the game folder but the launcher's own note, as { path: text }. */
function contents(dir = path.join(instancesDir, 'custom-a'), base = dir){
    return Object.assign({}, ...fs.readdirSync(dir, { withFileTypes: true }).map(entry => {
        const full = path.join(dir, entry.name)
        if(entry.isDirectory()) return contents(full, base)
        return entry.name === 'modpack.json' ? {} : { [path.relative(base, full).replaceAll(path.sep, '/')]: fs.readFileSync(full, 'utf8') }
    }))
}

/** A mod as Modrinth serves it. The body is the file name, so it tells which version it is. */
const mod = (project, name, more = {}) => ({ name: `mods/${name}`, urls: [`${CDN}data/${project}/versions/x/${name}`], ...more })
const serve = list => Object.fromEntries(list.map(({ name, urls }) => [urls[0], () => answer(200, name)]))

async function updates(){
    const game = path.join(instancesDir, 'custom-a')
    const put = (name, body) => fs.outputFileSync(path.join(game, name), body)
    const one = [mod('A', 'a-1.jar'), mod('B', 'b-1.jar'), mod('C', 'c-1.jar'), mod('D', 'd-1.jar'), mod('E', 'e.jar'),
        mod('F', 'f-1.jar', { env: { client: 'optional' } }), mod('G', 'g-1.jar', { env: { client: 'optional' } }), mod('H', 'H-1.jar')]
    const two = [mod('A', 'a-2.jar'), mod('B', 'b-2.jar'), mod('C', 'c-3.jar'), mod('E', 'e.jar'), mod('E', 'e-more.jar'),
        mod('F', 'f-2.jar', { env: { client: 'optional' } }), mod('G', 'g-2.jar', { env: { client: 'optional' } }), mod('H', 'h-1.jar', { body: 'mods/h-1.jar' }), mod('N', 'n-1.jar')]
    const first = async () => {
        await fs.remove(game)
        await run(await pack(one, {
            'overrides/config/same.txt': 'same', 'overrides/config/pack.txt': 'one', 'overrides/config/mine.txt': 'one', 'overrides/config/both.txt': 'one',
            'overrides/config/dropped.txt': 'one', 'overrides/config/kept.txt': 'one', 'overrides/mods/own-1.jar': 'own-1', 'overrides/saves/Map/level.dat': 'map', 'overrides/saves/Map/region': 'one'
        }), serve(one))
        // The player goes on from there.
        fs.renameSync(path.join(game, 'mods/b-1.jar'), path.join(game, 'mods/b-1.jar.disabled'))
        fs.renameSync(path.join(game, 'mods/f-1.jar.disabled'), path.join(game, 'mods/f-1.jar'))
        fs.removeSync(path.join(game, 'mods/c-1.jar'))
        put('mods/c-2.jar', 'updated by the player')
        put('mods/added.jar', 'added')
        put('config/mine.txt', 'mine'); put('config/both.txt', 'mine'); put('config/kept.txt', 'mine'); put('saves/Map/level.dat', 'played'); put('saves/World/level.dat', 'world')
    }
    const later = () => pack(two, {
        'overrides/config/same.txt': 'same', 'overrides/config/pack.txt': 'two', 'overrides/config/mine.txt': 'one', 'overrides/config/both.txt': 'two',
        'overrides/config/new.txt': 'new', 'overrides/mods/own-2.jar': 'own-2', 'overrides/saves/Map/level.dat': 'map two'
    })
    const projects = new Map([['mods/c-2.jar', 'C'], ['mods/added.jar', 'Z'], ['mods/a-1.jar', 'A'], ['mods/e.jar', 'E']])
    const bring = (content, pages, options = {}) => update({
        file, pack: content, instancesDir, id: 'custom-a', projects, userAgent: 'check', signal: new AbortController().signal, request: web(pages), ...options
    })
    const after = {
        'mods/a-2.jar': 'mods/a-2.jar', 'mods/b-2.jar.disabled': 'mods/b-2.jar', 'mods/c-3.jar': 'mods/c-3.jar', 'mods/e.jar': 'mods/e.jar', 'mods/e-more.jar': 'mods/e-more.jar',
        'mods/f-2.jar': 'mods/f-2.jar', 'mods/g-2.jar.disabled': 'mods/g-2.jar', 'mods/h-1.jar': 'mods/h-1.jar', 'mods/n-1.jar': 'mods/n-1.jar', 'mods/own-2.jar': 'own-2', 'mods/added.jar': 'added',
        'config/same.txt': 'same', 'config/pack.txt': 'two', 'config/mine.txt': 'mine', 'config/both.txt': 'mine', 'config/kept.txt': 'mine', 'config/new.txt': 'new',
        'saves/Map/level.dat': 'played', 'saves/Map/region': 'one', 'saves/World/level.dat': 'world'
    }

    await first()
    const before = contents()
    // Nothing changes when a download fails, or a file cannot be put in its place.
    await assert.rejects(bring(await later(), {}), { code: 'download' })
    assert.deepStrictEqual(contents(), before)
    put('config/new.txt/folder', 'in the way')
    await assert.rejects(bring(await later(), serve(two)))
    assert.deepStrictEqual(contents(), { ...before, 'config/new.txt/folder': 'in the way' })
    fs.removeSync(path.join(game, 'config/new.txt'))

    let last
    await bring(await later(), serve(two), { onProgress: state => last = { ...state } })
    assert.deepStrictEqual(contents(), after)
    // e.jar is the same in both, and stays beside the other file of its project.
    assert.strictEqual(last.total, 8)
    assert.deepStrictEqual(fs.readdirSync(instancesDir), ['custom-a'])

    // Once more changes nothing and downloads nothing.
    await bring(await later(), {})
    assert.deepStrictEqual(contents(), after)

    // A crash in the middle left some of both.
    await first()
    fs.removeSync(path.join(game, 'mods/a-1.jar'))
    put('mods/a-2.jar', 'mods/a-2.jar')
    put('config/pack.txt', 'two')
    await bring(await later(), serve(two))
    assert.deepStrictEqual(contents(), after)

    // A note that names files outside the game folder is not followed.
    fs.writeFileSync(path.join(instancesDir, 'outside'), 'x')
    fs.writeJsonSync(path.join(game, 'modpack.json'), { files: { '../outside': { sha512: sha512('x') } } })
    await bring(await later(), {})
    assert.deepStrictEqual(contents(), after)
    assert(fs.existsSync(path.join(instancesDir, 'outside')))
}

async function main(){
    fs.outputFileSync(path.join(instancesDir, 'custom-other', 'options.txt'), 'mine')
    // What a crash left behind.
    fs.outputFileSync(path.join(instancesDir, 'custom-installing', 'old.txt'), 'old')

    const other = 'https://github.com/x/moved.jar'
    const full = await pack([
        { name: 'mods/a.jar' },
        { name: 'mods/off.jar', env: { client: 'optional' } },
        { name: 'shaderpacks/s.zip', env: { client: 'optional' } },
        { name: 'mods/moved.jar', urls: [other] },
        { name: 'mods/twice.jar', urls: [`${CDN}dead`, `${CDN}mods/twice.jar`] },
        { name: 'config/a.txt' },
        { name: 'fabric-loader.json' }
    ], { 'overrides/config/a.txt': 'from the pack', 'overrides/mods/own.jar': 'own', 'overrides/mods/old.zip': 'old', 'overrides/empty.txt': '', 'overrides/Modrinth.json': '{}' })
    assert.strictEqual(unchecked(full), 3)
    const redirect = to => answer(302, '', { location: to })
    let last
    const pages = {
        [`${CDN}mods/a.jar`]: answer(200, 'mods/a.jar'), [`${CDN}mods/off.jar`]: answer(200, 'mods/off.jar'), [`${CDN}shaderpacks/s.zip`]: answer(200, 'shaderpacks/s.zip'),
        [other]: redirect('/x/2'), 'https://github.com/x/2': redirect('https://files.example/3'), 'https://files.example/3': redirect('https://files.example/4'),
        'https://files.example/4': answer(200, 'mods/moved.jar'),
        [`${CDN}mods/twice.jar`]: [answer(200, 'damaged'), answer(200, 'mods/twice.jar')],
        [`${CDN}config/a.txt`]: [new Error('connection lost'), answer(200, 'config/a.txt')]
    }
    await run(full, pages, { onProgress: state => last = { ...state } })
    assert.deepStrictEqual(fs.readdirSync(instancesDir).sort(), ['custom-a', 'custom-other'])
    assert.deepStrictEqual(fs.readdirSync(path.join(instancesDir, 'custom-a')).sort(), ['config', 'empty.txt', 'modpack.json', 'mods', 'shaderpacks'])
    assert.deepStrictEqual(fs.readdirSync(path.join(instancesDir, 'custom-a', 'mods')).sort(), ['a.jar', 'moved.jar', 'off.jar.disabled', 'old.zip', 'own.jar', 'twice.jar'])
    assert.strictEqual(text('config/a.txt'), 'from the pack')
    assert.strictEqual(text('mods/twice.jar'), 'mods/twice.jar')
    // Bytes of a failed try do not count.
    const total = full.files.reduce((sum, { size }) => sum + size, 0)
    assert.deepStrictEqual(last, { done: 6, total: 6, received: total, size: total })
    await fs.remove(path.join(instancesDir, 'custom-a'))

    const good = { [`${CDN}a`]: () => answer(200, 'a') }
    await leavesNothing({ code: 'download', detail: 'b' }, await pack([{ name: 'a' }, { name: 'b' }]), good)
    await leavesNothing({ code: 'download', detail: 'b' }, await pack([{ name: 'a' }, { name: 'b' }]), { ...good, [`${CDN}b`]: () => answer(200, 'evil') })
    await leavesNothing({ code: 'download' }, await pack([{ name: 'b' }]), { [`${CDN}b`]: () => redirect('http://cdn.modrinth.com/a') })
    await leavesNothing({ code: 'download' }, await pack([{ name: 'b' }]), { [`${CDN}b`]: () => redirect(`${CDN}b`) })

    await leavesNothing({ code: 'ENOSPC' }, await pack([{ name: 'a' }]), { [`${CDN}a`]: () => {
        throw Object.assign(new Error('full'), { code: 'ENOSPC' })
    } })

    // Settings that were cut short, or are more than they say.
    for(const size of [2, 4]){
        const cut = await pack([], { 'overrides/a.txt': 'abc' })
        cut.overrides[0].size = size
        await leavesNothing({ code: 'notPack', detail: 'a.txt' }, cut, {})
    }

    // Stopped by the player while a download hangs.
    const stopped = new AbortController()
    const hangs = (_url, { signal }) => new Promise((_, reject) => {
        // The real request also refuses a signal that has fired already.
        if(signal.aborted) return reject(signal.reason)
        signal.addEventListener('abort', () => reject(signal.reason))
        setImmediate(() => stopped.abort())
    })
    await leavesNothing({ name: 'AbortError' }, await pack([{ name: 'a' }, { name: 'b' }]), {}, { signal: stopped.signal, request: hangs })
    assert.strictEqual(fs.readFileSync(path.join(instancesDir, 'custom-other', 'options.txt'), 'utf8'), 'mine')
    await fs.remove(path.join(instancesDir, 'custom-other'))
    await updates()
    process.exitCode = 0
    console.log('check-packinstall passed')
}

// A promise that never settles would end this without a word.
process.exitCode = 1
main().finally(() => fs.removeSync(tmp)).catch(err => {
    console.error(err)
    process.exit(1)
})
