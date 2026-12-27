// Installs what mrpack.js read from a modpack. The game folder appears only once all of it is there.
const crypto = require('crypto')
const fs = require('fs-extra')
const path = require('path')
const { pipeline } = require('stream/promises')
const { setTimeout: sleep } = require('timers/promises')
const StreamZip = require('node-stream-zip')

const { httpsRequest } = require('./modrinth')
const { patiently } = require('./patientdownload')

// No version can have this id. What a crash leaves here is removed by sweep.
const STAGING = 'custom-installing'
const AT_A_TIME = 8
const REDIRECTS = 5
const MOD = /^mods\/[^/]+\.jar$/i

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

async function unpack(zip, { path: name, entry, size }, to, signal){
    let written = 0
    try {
        await fs.ensureDir(path.dirname(to))
        await pipeline(await zip.stream(entry), async function*(chunks){
            for await (const chunk of chunks){
                written += chunk.length
                if(written > size) break
                yield chunk
            }
        }, fs.createWriteStream(to), { signal })
        // The zip library does not notice an entry that was cut short.
        if(written !== size) throw new Error('It has another size than the pack says.')
    } catch(err) {
        signal.throwIfAborted()
        throw err.code === 'ENOSPC' ? err : fault('notPack', name, err)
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
 * @param {(state: {done: number, received: number}) => void} [options.onProgress] Files finished and bytes so far.
 * @throws {Error} With code download or notPack and the file as detail, ENOSPC, or the reason of the signal.
 */
async function install({ file, pack, instancesDir, id, userAgent, signal, onProgress = () => {}, request = httpsRequest }){
    const staging = path.join(instancesDir, STAGING)
    const failed = new AbortController()
    const stop = AbortSignal.any([signal, failed.signal])
    const state = { done: 0, received: 0 }
    const received = bytes => {
        state.received += bytes
        onProgress(state)
    }
    await sweep(instancesDir)
    await fs.ensureDir(staging)
    try {
        const queue = [...pack.files]
        const worker = async () => {
            for(let next; (next = queue.shift());){
                stop.throwIfAborted()
                // Optional mods start switched off, the Mods tab turns them on.
                const name = next.optional && MOD.test(next.path) ? `${next.path}.disabled` : next.path
                await download(next, path.join(staging, name), { request, userAgent, signal: stop, received })
                state.done++
                onProgress(state)
            }
        }
        // All of them have to end before the folder can go.
        await Promise.all(Array.from({ length: AT_A_TIME }, () => worker().catch(err => failed.abort(err))))
        stop.throwIfAborted()

        const zip = new StreamZip.async({ file, skipEntryNameValidation: true })
        try {
            for(const override of pack.overrides) await unpack(zip, override, path.join(staging, override.path), stop)
        } finally {
            await zip.close().catch(() => {})
        }
        stop.throwIfAborted()
        await fs.move(staging, path.join(instancesDir, id))
    } catch(err) {
        await sweep(instancesDir).catch(() => {})
        throw err
    }
}

module.exports = { install, download, sweep, packFile }
