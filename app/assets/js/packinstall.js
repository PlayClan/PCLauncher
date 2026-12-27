// Installs what mrpack.js read from a modpack. The game folder appears, or changes, only once all of it is there.
const crypto = require('crypto')
const fs = require('fs-extra')
const path = require('path')
const { pipeline } = require('stream/promises')
const { setTimeout: sleep } = require('timers/promises')
const StreamZip = require('node-stream-zip')

const { httpsRequest, projectOfUrl } = require('./modrinth')
const { safePath } = require('./mrpack')
const { patiently } = require('./patientdownload')

// No version can have this id. What a crash leaves here is removed by sweep.
const STAGING = 'custom-installing'
const AT_A_TIME = 8
const REDIRECTS = 5
const MOD = /^mods\/[^/]+\.jar$/i
const OFF = '.disabled'
// Says which files of a game folder came with its modpack, and what they were.
const MANIFEST = 'modpack.json'

const fault = (code, detail, cause) => Object.assign(new Error(`${code}: ${detail}`, { cause }), { code, detail })

const sweep = instancesDir => fs.remove(path.join(instancesDir, STAGING))

/** Where a pack from Modrinth waits until it is installed. */
const packFile = instancesDir => path.join(instancesDir, `${STAGING}.mrpack`)

/** GET a file. The checksum decides whether it is the right one, so a redirect may lead to any host. */
async function open(request, url, options){
    for(let left = REDIRECTS;; left--){
        const res = await request(url, { method: 'GET', ...options })
        if(res.statusCode === 200) return res
        res.on('error', () => {}).resume()
        const next = URL.parse(res.headers.location ?? '', url)
        if(![301, 302, 303, 307, 308].includes(res.statusCode) || left === 0 || next?.protocol !== 'https:'){
            throw Object.assign(new Error(`${new URL(url).host} answered ${res.statusCode}.`), { statusCode: res.statusCode, headers: res.headers })
        }
        url = next.href
    }
}

/**
 * Download a file that has to match its checksum.
 *
 * @param {{path: string, urls: string[], sha512: string}} source path is what errors call it.
 * @param {string} to
 * @param {Object} options
 * @param {(bytes: number) => void} options.received Told of every piece. Below zero when a try failed and its pieces are lost.
 */
async function download({ path: name, urls, sha512 }, to, { request = httpsRequest, userAgent, signal, received }){
    await fs.ensureDir(path.dirname(to))
    let failure
    // Twice each, one lost connection should not end an install of hundreds of files.
    for(const url of [...urls, ...urls]){
        let got = 0
        try {
            return await patiently(async () => {
                const res = await open(request, url, { headers: { 'User-Agent': userAgent }, signal })
                const hash = crypto.createHash('sha512')
                await pipeline(res, async function*(chunks){
                    for await (const chunk of chunks){
                        hash.update(chunk)
                        got += chunk.length
                        received(chunk.length)
                        yield chunk
                    }
                }, fs.createWriteStream(to), { signal })
                if(hash.digest('hex') !== sha512) throw new Error('It arrived damaged.')
            }, ms => sleep(ms, null, { signal }))
        } catch(err) {
            signal.throwIfAborted()
            if(err.code === 'ENOSPC') throw err
            received(-got)
            failure = err
        }
    }
    throw fault('download', name, failure)
}

/** @returns {Promise<string>} The SHA-512 of the file. */
async function unpack(zip, { path: name, entry, size }, to, signal){
    let written = 0
    const hash = crypto.createHash('sha512')
    try {
        await fs.ensureDir(path.dirname(to))
        await pipeline(await zip.stream(entry), async function*(chunks){
            for await (const chunk of chunks){
                written += chunk.length
                if(written > size) break
                hash.update(chunk)
                yield chunk
            }
        }, fs.createWriteStream(to), { signal })
        // The zip library does not notice an entry that was cut short.
        if(written !== size) throw new Error('It has another size than the pack says.')
        return hash.digest('hex')
    } catch(err) {
        signal.throwIfAborted()
        throw err.code === 'ENOSPC' ? err : fault('notPack', name, err)
    }
}

/**
 * Puts files of a pack into a folder.
 *
 * @returns {Promise<Map<string, string>>} The SHA-512 of each override by its path.
 */
async function gather({ file, files, overrides, to, userAgent, signal, onProgress = () => {}, request }){
    const failed = new AbortController()
    const stop = AbortSignal.any([signal, failed.signal])
    const state = { done: 0, total: files.length, received: 0, size: files.reduce((sum, { size }) => sum + size, 0) }
    const received = bytes => {
        state.received += bytes
        onProgress(state)
    }
    const queue = [...files]
    const worker = async () => {
        for(let next; (next = queue.shift());){
            stop.throwIfAborted()
            await download(next, path.join(to, next.path), { request, userAgent, signal: stop, received })
            state.done++
            onProgress(state)
        }
    }
    // All of them have to end before the folder can go.
    await Promise.all(Array.from({ length: AT_A_TIME }, () => worker().catch(err => failed.abort(err))))
    stop.throwIfAborted()

    const hashes = new Map()
    const zip = new StreamZip.async({ file, skipEntryNameValidation: true })
    try {
        for(const override of overrides) hashes.set(override.path, await unpack(zip, override, path.join(to, override.path), stop))
    } finally {
        await zip.close().catch(() => {})
    }
    stop.throwIfAborted()
    return hashes
}

const projectOf = ({ urls }) => urls.map(projectOfUrl).find(Boolean)

/** Overrides go over the files of the same name. */
const manifestOf = (files, hashes) => ({ files: Object.fromEntries([
    ...files.map(entry => [entry.path, { sha512: entry.sha512, project: projectOf(entry) }]),
    ...[...hashes].map(([name, sha512]) => [name, { sha512 }])
]) })

/** Notes in a game folder, made without this launcher, which files its modpack put there. Then update knows them. */
async function writeManifest({ file, pack, dir, signal }){
    const scratch = path.join(dir, '.pack')
    try {
        const hashes = await gather({ file, files: [], overrides: pack.overrides, to: scratch, signal })
        await fs.writeJson(path.join(dir, MANIFEST), manifestOf(pack.files, hashes))
    } finally {
        await fs.remove(scratch)
    }
}

/** Makes a game folder, which appears only once fill has put all of it in place. */
async function build(instancesDir, id, signal, fill){
    const staging = path.join(instancesDir, STAGING)
    await sweep(instancesDir)
    await fs.ensureDir(staging)
    try {
        await fill(staging)
        signal.throwIfAborted()
        await fs.move(staging, path.join(instancesDir, id))
    } catch(err) {
        await sweep(instancesDir).catch(() => {})
        throw err
    }
}

/**
 * @param {Object} options
 * @param {string} options.file The .mrpack file.
 * @param {Object} options.pack What mrpack.js read from it.
 * @param {string} options.instancesDir
 * @param {string} options.id Names the new game folder.
 * @param {string} options.userAgent
 * @param {AbortSignal} options.signal Stops the install.
 * @param {(state: {done: number, total: number, received: number, size: number}) => void} [options.onProgress] Files and bytes, so far and in all.
 * @throws {Error} With code download or notPack and the file as detail, ENOSPC, or the reason of the signal.
 */
async function install({ file, pack, instancesDir, id, ...options }){
    await build(instancesDir, id, options.signal, async staging => {
        const hashes = await gather({ file, files: pack.files, overrides: pack.overrides, to: staging, ...options })
        // Optional mods start switched off, the Mods tab turns them on.
        for(const { path: name } of pack.files.filter(entry => entry.optional && MOD.test(entry.path) && !hashes.has(entry.path))){
            await fs.rename(path.join(staging, name), path.join(staging, name + OFF))
        }
        await fs.writeJson(path.join(staging, MANIFEST), manifestOf(pack.files, hashes))
    })
}

const isFile = file => fs.stat(file).then(stat => stat.isFile(), () => false)

async function sha512Of(file){
    const hash = crypto.createHash('sha512')
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
    return hash.digest('hex')
}

/** On a Mac and on Windows names that differ only in case are one file. A mod is the same one while it is switched off. */
const keyOf = name => name.toLowerCase().replace(/^(mods\/[^/]+\.jar)\.disabled$/, '$1')

// Worlds belong to the player from the first start on.
const isWorld = name => /^saves\//i.test(name)

/** What the pack put into the folder, by key. The file lies in the game folder, so its paths are checked like a pack's. */
async function readManifest(dir){
    const { files = {} } = await fs.readJson(path.join(dir, MANIFEST)).catch(() => ({}))
    return new Map(Object.entries(files).filter(([name]) => {
        try {
            return !isWorld(safePath(name))
        } catch(_) {
            return false
        }
    }).map(([name, entry]) => [keyOf(name), { path: name, ...entry }]))
}

/**
 * Brings the game folder of a modpack to another version of it. The pack's mods are replaced, and one that is
 * switched off stays so. Other files are replaced only as the pack left them. Worlds and what the player added stay.
 * After a crash in the middle, running it again finishes it.
 *
 * @param {Object} options As for install.
 * @param {Map<string, string>} options.projects The Modrinth projects of the jars in mods, by path in the game folder.
 *     The player may have put in another version of a mod of the pack.
 */
async function update({ file, pack, instancesDir, id, projects, ...options }){
    const dir = path.join(instancesDir, id)
    const staging = path.join(instancesDir, STAGING)
    const fresh = path.join(staging, 'new')
    const old = await readManifest(dir)
    const inPlace = async name => {
        for(const found of MOD.test(name) ? [name, name + OFF] : [name]) if(await isFile(path.join(dir, found))) return found
    }

    const overridden = new Set(pack.overrides.map(entry => keyOf(entry.path)))
    const files = pack.files.filter(entry => !isWorld(entry.path) && !overridden.has(keyOf(entry.path)))
    const overrides = pack.overrides.filter(entry => !isWorld(entry.path))
    const next = new Set([...files, ...overrides].map(entry => keyOf(entry.path)))
    const wanted = []
    const gone = new Set()
    // Files that are right already, in lower case. A project can have several files in one pack.
    const kept = new Set()

    /** Where a file of the new pack goes, or null when what is there stays. */
    async function place(entry, sha512){
        const before = old.get(keyOf(entry.path))
        const here = await inPlace(entry.path) ?? (before && await inPlace(before.path))
        const found = here && await sha512Of(path.join(dir, here))
        if(!MOD.test(entry.path)) return here && (found === sha512 || found !== before?.sha512) ? null : entry.path

        const project = entry.urls && projectOf(entry)
        const others = project ? [
            ...[...projects].filter(([, other]) => other === project).map(([name]) => name),
            ...await Promise.all([...old.values()].filter(other => other.project === project).map(other => inPlace(other.path)))
        ] : []
        const present = [...new Set([here, ...others].filter(Boolean))]
        const off = present.length ? present.every(name => name.endsWith(OFF)) : entry.optional
        const target = entry.path + (off ? OFF : '')
        for(const name of present) if(name !== target) gone.add(name)
        if(found !== sha512 || here !== target) return target
        kept.add(here.toLowerCase())
        return null
    }

    await sweep(instancesDir)
    await fs.ensureDir(fresh)
    try {
        for(const entry of files){
            const target = await place(entry, entry.sha512)
            if(target) wanted.push({ ...entry, target })
        }
        const hashes = await gather({ file, files: wanted, overrides, to: fresh, ...options })
        for(const entry of overrides){
            const target = await place(entry, hashes.get(entry.path))
            if(target) wanted.push({ ...entry, target })
        }
        for(const [key, entry] of old){
            const here = next.has(key) ? null : await inPlace(entry.path)
            if(here && await sha512Of(path.join(dir, here)) === entry.sha512) gone.add(here)
        }
        for(const name of gone) if(kept.has(name.toLowerCase())) gone.delete(name)
        await fs.writeJson(path.join(fresh, MANIFEST), manifestOf(files, hashes))
        wanted.push({ path: MANIFEST, target: MANIFEST })
        options.signal.throwIfAborted()
        await swap({ dir, fresh, aside: path.join(staging, 'old'), wanted, gone })
    } finally {
        await sweep(instancesDir).catch(() => {})
    }
}

/** Puts the new files in and takes the old ones out. When one cannot be moved, all of it is undone. */
async function swap({ dir, fresh, aside, wanted, gone }){
    const undo = []
    const move = async (from, to) => {
        await fs.move(from, to)
        undo.push(() => fs.move(to, from))
    }
    try {
        for(const name of new Set([...gone, ...wanted.map(({ target }) => target)])){
            if(await isFile(path.join(dir, name))) await move(path.join(dir, name), path.join(aside, name))
        }
        for(const { path: name, target } of wanted) await move(path.join(fresh, name), path.join(dir, target))
    } catch(err) {
        for(const back of undo.reverse()) await back()
        throw err
    }
}

module.exports = { build, install, update, writeManifest, download, unpack, sweep, packFile, readManifest }
