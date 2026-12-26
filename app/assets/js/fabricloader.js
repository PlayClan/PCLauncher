// A newer Fabric Loader than the pack ships, from Fabric's own servers. https://meta.fabricmc.net/
// What they send decides how Java is started, so it is checked before any of it is used.
const crypto = require('crypto')
const fs     = require('fs-extra')
const path   = require('path')

const { matches }      = require('./modcompat')
const { httpsRequest, ModrinthError } = require('./modrinth')

const META  = 'https://meta.fabricmc.net/v2/versions/loader'
const MAVEN = 'https://maven.fabricmc.net/'
const STATE = 'fabric-loader.json'
// Properties and plain on/off switches. Other options can run programs or load agents.
const JVM_ARGUMENT = /^(-D|-XX:[+-]\w+$)/

const newer = (version, than) => matches(version, `>${than}`) === true
const sha1 = data => crypto.createHash('sha1').update(data).digest('hex')
const unsafe = what => new Error(`Fabric sent ${what} that was not expected.`)

/** Where Maven keeps group:artifact:version. */
function libraryPath(name){
    const parts = /^([\w.-]+):([\w.-]+):([\w.+-]+)$/.exec(name)
    if(!parts || name.includes('..')) throw unsafe('a library name')
    const [, group, artifact, version] = parts
    return `${group.replaceAll('.', '/')}/${artifact}/${version}/${artifact}-${version}.jar`
}

async function get(request, userAgent, url){
    const offline = err => { throw new ModrinthError('offline', err.message) }
    const res = await request(new URL(url), { method: 'GET', headers: { 'User-Agent': userAgent } }).catch(offline)
    if(res.statusCode !== 200){
        res.resume()
        throw new Error(`${url} answered ${res.statusCode}.`)
    }
    return Buffer.concat(await res.toArray().catch(offline))
}

function createClient({ userAgent, request = httpsRequest }){
    const json = async url => JSON.parse((await get(request, userAgent, url)).toString('utf8'))
    let latestFor = new Map()

    return {
        /** The newest stable loader for a Minecraft version. */
        async latest(gameVersion){
            if(!latestFor.has(gameVersion)){
                const list = await json(`${META}/${encodeURIComponent(gameVersion)}`)
                const version = list.find(entry => entry.loader?.stable)?.loader.version
                if(!/^[\w.+-]+$/.test(version ?? '')) throw unsafe('a version list')
                latestFor.set(gameVersion, version)
            }
            return latestFor.get(gameVersion)
        },

        /**
         * Download a loader with its libraries and use it for this instance from now on.
         * The pack's own files stay where they are.
         */
        async install({ instanceDir, libraryDir, gameVersion, version }){
            const profile = await json(`${META}/${encodeURIComponent(gameVersion)}/${encodeURIComponent(version)}/profile/json`)
            const { id, mainClass, libraries, arguments: args = {} } = profile
            const jvm = args.jvm ?? []
            if(!/^[\w.+-]+$/.test(id ?? '') || !/^net\.fabricmc\.[\w.]+$/.test(mainClass ?? '')) throw unsafe('a profile')
            if(args.game?.length || !jvm.every(a => typeof a === 'string' && JVM_ARGUMENT.test(a))) throw unsafe('a start option')
            if(!libraries?.some(l => l.name === `net.fabricmc:fabric-loader:${version}`)) throw unsafe('a library list')

            const installed = []
            for(const { name, url, sha1: listed } of libraries){
                if(url !== MAVEN) throw unsafe('a download address')
                const relative = libraryPath(name)
                const file = path.join(libraryDir, relative)
                // The loader's own entry carries no checksum, Maven keeps one next to every file.
                const expected = listed ?? (await get(request, userAgent, `${MAVEN}${relative}.sha1`)).toString('utf8').trim()
                if(!fs.existsSync(file) || sha1(await fs.readFile(file)) !== expected){
                    const data = await get(request, userAgent, MAVEN + relative)
                    if(sha1(data) !== expected) throw new Error(`${name} arrived damaged.`)
                    await fs.outputFile(`${file}.part`, data)
                    await fs.rename(`${file}.part`, file)
                }
                installed.push({ name, path: relative })
            }

            // Written last: until then the pack's loader is what starts.
            const state = path.join(instanceDir, STATE)
            await fs.outputJson(`${state}.tmp`, {
                minecraft: gameVersion, version,
                manifest: { id, mainClass, arguments: { game: [], jvm } },
                libraries: installed
            }, { spaces: 4 })
            await fs.rename(`${state}.tmp`, state)
        }
    }
}

/**
 * The loader to start with instead of the pack's, if there is one. It counts only while it
 * is newer than the pack's, and all of its files are here.
 */
function active(instanceDir, libraryDir, gameVersion, packVersion){
    let state
    try {
        state = fs.readJsonSync(path.join(instanceDir, STATE))
    } catch(_) {
        return null
    }
    if(state.minecraft !== gameVersion || !newer(state.version, packVersion)) return null
    return state.libraries.every(l => fs.existsSync(path.join(libraryDir, l.path))) ? state : null
}

/** The classpath entries of an active loader, by group and artifact like the pack's own. */
function classpath(state, libraryDir){
    return Object.fromEntries(state.libraries.map(l => [l.name.split(':').slice(0, 2).join(':'), path.join(libraryDir, l.path)]))
}

const revert = instanceDir => fs.remove(path.join(instanceDir, STATE))

module.exports = { createClient, active, classpath, newer, revert }
