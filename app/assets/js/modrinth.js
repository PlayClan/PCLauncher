// Client for the public Modrinth API. https://docs.modrinth.com/api/
// Everything Modrinth sends back is untrusted: callers must not put it into HTML.
const crypto = require('crypto')
const fs     = require('fs-extra')
const https  = require('https')
const path   = require('path')

const API = 'https://api.modrinth.com/v2'
const CDN = 'https://cdn.modrinth.com/'
const CACHE_MS = 60 * 60 * 1000
const TIMEOUT_MS = 15000
const IMAGE_LIMIT = 2 * 1024 * 1024
const CLIENT_ENVIRONMENTS = [
    'client_and_server', 'client_only', 'client_only_server_optional', 'singleplayer_only',
    'client_or_server', 'client_or_server_prefers_both', 'server_only_client_optional'
]

class ModrinthError extends Error {
    /**
     * @param {'off'|'offline'|'gone'|'ratelimit'|'notfound'|'http'|'badfile'} code
     * @param {string} message
     */
    constructor(code, message){
        super(message)
        this.name = 'ModrinthError'
        this.code = code
    }
}

/**
 * GET a URL, following no redirects. Resolves with the response stream.
 */
function httpsRequest(url, { method, headers, body, signal }){
    return new Promise((resolve, reject) => {
        const req = https.request(url, { method, headers, signal, timeout: TIMEOUT_MS }, resolve)
        req.on('timeout', () => req.destroy(new Error('Timed out')))
        req.on('error', reject)
        req.end(body)
    })
}

async function readJson(res){
    const chunks = []
    for await (const chunk of res) chunks.push(chunk)
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** @param {() => boolean} [options.allowed] Nothing is sent while this says no. */
function createClient({ userAgent, request = httpsRequest, now = Date.now, allowed = () => true }){
    const cache = new Map()
    let blockedUntil = 0

    async function send(url, options){
        if(!allowed()) throw new ModrinthError('off', 'Modrinth is turned off.')
        if(now() < blockedUntil){
            throw new ModrinthError('ratelimit', 'Too many requests to Modrinth.')
        }
        let res
        try {
            res = await request(url, { ...options, headers: { 'User-Agent': userAgent, ...options.headers } })
        } catch(err) {
            throw new ModrinthError('offline', err.message)
        }
        const reset = Number(res.headers['x-ratelimit-reset']) || 60
        if(res.statusCode === 429 || res.headers['x-ratelimit-remaining'] === '0'){
            blockedUntil = now() + reset * 1000
        }
        if(res.statusCode !== 200){
            res.resume()
            const code = { 404: 'notfound', 410: 'gone', 429: 'ratelimit' }[res.statusCode] ?? 'http'
            throw new ModrinthError(code, `Modrinth answered ${res.statusCode}.`)
        }
        return res
    }

    /**
     * A JSON call, answered from memory for an hour.
     */
    async function api(endpoint, { query, body } = {}){
        const url = new URL(API + endpoint)
        for(const [key, value] of Object.entries(query ?? {})){
            url.searchParams.set(key, typeof value === 'object' ? JSON.stringify(value) : value)
        }
        const payload = body ? JSON.stringify(body) : undefined
        const key = `${url} ${payload ?? ''}`
        const hit = cache.get(key)
        if(hit && now() - hit.time < CACHE_MS) return hit.value

        const res = await send(url, {
            method: payload ? 'POST' : 'GET',
            headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {},
            body: payload
        })
        let value
        try {
            value = await readJson(res)
        } catch(err) {
            throw new ModrinthError('offline', err.message)
        }
        cache.set(key, { time: now(), value })
        return value
    }

    return {
        search({ query = '', type = 'mod', loader, gameVersion, sort = 'relevance', offset = 0, limit = 20 }){
            const facets = [[`project_type:${type}`]]
            // Entries of one facet are alternatives, so any of the loaders will do.
            if(loader) facets.push([].concat(loader).map(l => `categories:${l}`))
            if(gameVersion) facets.push([`versions:${gameVersion}`])
            // Packs have no client or server side to filter on.
            if(type === 'mod') facets.push(CLIENT_ENVIRONMENTS.map(e => `environment:${e}`))
            return api('/search', { query: { query, index: sort, offset, limit, facets } })
        },

        projects(ids){
            return ids.length ? api('/projects', { query: { ids: [...ids].sort() } }) : Promise.resolve([])
        },

        projectVersions(project, loader, gameVersion){
            return api(`/project/${encodeURIComponent(project)}/version`, { query: {
                ...(loader && { loaders: [].concat(loader) }), ...(gameVersion && { game_versions: [gameVersion] }), include_changelog: 'false'
            } })
        },

        version(id){
            return api(`/version/${encodeURIComponent(id)}`)
        },

        /** The version each SHA-1 belongs to. Unknown files are left out. */
        versionsByHash(hashes){
            return hashes.length ? api('/version_files', { body: { hashes, algorithm: 'sha1' } }) : Promise.resolve({})
        },

        /** The newest compatible version of the project behind each SHA-1. Any of several game versions will do. */
        latestByHash(hashes, loader, gameVersion, versionTypes){
            return hashes.length ? api('/version_files/update', { body: {
                hashes, algorithm: 'sha1', loaders: [].concat(loader), game_versions: [].concat(gameVersion),
                ...(versionTypes ? { version_types: versionTypes } : {})
            } }) : Promise.resolve({})
        },

        /** A project icon from Modrinth's file server, as bytes. */
        async image(url){
            if(!url.startsWith(CDN)){
                throw new ModrinthError('badfile', `Not a Modrinth image: ${url}`)
            }
            const res = await send(new URL(url), { method: 'GET', headers: {} })
            const chunks = []
            let size = 0
            for await (const chunk of res){
                size += chunk.length
                if(size > IMAGE_LIMIT) throw new ModrinthError('badfile', 'The image is too large.')
                chunks.push(chunk)
            }
            return Buffer.concat(chunks)
        },

        /**
         * Download one file of a version into a folder. The file only appears
         * under its own name once its SHA-512 has matched.
         *
         * @returns {Promise<string>} The path of the file.
         */
        async download(file, folder, extension = 'jar'){
            const name = safeFileName(file.filename, extension)
            if(!file.url.startsWith(CDN)){
                throw new ModrinthError('badfile', `Not a Modrinth download: ${file.url}`)
            }
            const res = await send(new URL(file.url), { method: 'GET', headers: {} })
            await fs.ensureDir(folder)
            const target = path.join(folder, name)
            const part = `${target}.part`
            const hash = crypto.createHash('sha512')
            try {
                const out = fs.createWriteStream(part)
                await require('stream/promises').pipeline(res, async function*(source){
                    for await (const chunk of source){
                        hash.update(chunk)
                        yield chunk
                    }
                }, out)
                if(hash.digest('hex') !== file.hashes.sha512){
                    throw new ModrinthError('badfile', `${name} arrived damaged.`)
                }
                await fs.rename(part, target)
            } catch(err) {
                await fs.remove(part)
                throw err instanceof ModrinthError ? err : new ModrinthError('offline', err.message)
            }
            return target
        }
    }
}

/**
 * A file name from the network, refused unless it is a plain name of the expected kind.
 */
function safeFileName(name, extension = 'jar'){
    if(typeof name !== 'string' || !/^[^<>:"/\\|?*]+$/.test(name) || !name.endsWith(`.${extension}`) || name.startsWith('.') || [...name].some(c => c < ' ')){
        throw new ModrinthError('badfile', `Unsafe file name: ${name}`)
    }
    return name
}

/** The project of a Modrinth download address, so a mod is known before it is downloaded. */
function projectOfUrl(url){
    return /^https:\/\/cdn\.modrinth\.com\/data\/([^/]+)\/versions\//.exec(url)?.[1]
}

/**
 * The file of a version that a launcher should install.
 */
function primaryFile(version){
    return version.files.find(f => f.primary) ?? version.files[0]
}

/**
 * The newest of a list of versions, preferring releases, then betas.
 */
function preferredVersion(versions){
    const newest = [...versions].sort((a, b) => b.date_published.localeCompare(a.date_published))
    for(const type of ['release', 'beta']){
        const found = newest.find(v => v.version_type === type)
        if(found) return found
    }
    return newest[0]
}

module.exports = { createClient, ModrinthError, primaryFile, preferredVersion, safeFileName, projectOfUrl, httpsRequest }
