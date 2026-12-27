// Self check of the modpack installer, without the network: node scripts/check-packinstall.js
const assert = require('assert')
const crypto = require('crypto')
const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const { Readable } = require('stream')
const AdmZip = require('adm-zip')

const { read, unchecked } = require('../app/assets/js/mrpack')
const { install } = require('../app/assets/js/packinstall')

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
    assert.deepStrictEqual(fs.readdirSync(path.join(instancesDir, 'custom-a')).sort(), ['config', 'empty.txt', 'mods', 'shaderpacks'])
    assert.deepStrictEqual(fs.readdirSync(path.join(instancesDir, 'custom-a', 'mods')).sort(), ['a.jar', 'moved.jar', 'off.jar.disabled', 'old.zip', 'own.jar', 'twice.jar'])
    assert.strictEqual(text('config/a.txt'), 'from the pack')
    assert.strictEqual(text('mods/twice.jar'), 'mods/twice.jar')
    // Bytes of a failed try do not count.
    assert.deepStrictEqual(last, { done: 6, received: full.files.reduce((sum, { size }) => sum + size, 0) })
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
        signal.addEventListener('abort', () => reject(signal.reason))
        setImmediate(() => stopped.abort())
    })
    await leavesNothing({ name: 'AbortError' }, await pack([{ name: 'a' }, { name: 'b' }]), {}, { signal: stopped.signal, request: hangs })
    assert.strictEqual(fs.readFileSync(path.join(instancesDir, 'custom-other', 'options.txt'), 'utf8'), 'mine')
    console.log('check-packinstall passed')
}

main().finally(() => fs.removeSync(tmp)).catch(err => {
    console.error(err)
    process.exit(1)
})
