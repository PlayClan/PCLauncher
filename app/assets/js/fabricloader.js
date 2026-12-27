// Fabric and Quilt loaders from their own servers, https://meta.fabricmc.net/ and https://meta.quiltmc.org/.
// A newer Fabric Loader than a pack ships, or the loader of one of the player's own versions.
// What they send decides how Java is started, so it is checked before any of it is used.
const crypto = require('crypto')
const fs     = require('fs-extra')
const path   = require('path')

const { mcVersionAtLeast } = require('helios-core/common')
const { matches }      = require('./modcompat')
const { patiently } = require('./patientdownload')
const { httpsRequest, ModrinthError } = require('./modrinth')

const FABRIC_MAVEN = 'https://maven.fabricmc.net/'
const LOADERS = {
    fabric: {
        name: 'Fabric',
        meta: 'https://meta.fabricmc.net/v2/versions/loader',
        artifact: 'net.fabricmc:fabric-loader',
        mainClass: /^net\.fabricmc\.[\w.]+$/,
        hosts: [FABRIC_MAVEN]
    },
    quilt: {
        name: 'Quilt',
        meta: 'https://meta.quiltmc.org/v3/versions/loader',
        artifact: 'org.quiltmc:quilt-loader',
        mainClass: /^org\.quiltmc\.[\w.]+$/,
        // Quilt is built on a few of Fabric's libraries.
        hosts: ['https://maven.quiltmc.org/repository/release/', FABRIC_MAVEN]
    }
}
// Both sites list every loader for every Minecraft version, also those that cannot start it. A loader
// reads the game with its ASM library, which has to know the Java the game was built for, newest first.
// https://asm.ow2.io/versions.html
const ASM_FOR = [
    ['26.1', '9.8'],   // Java 25
    ['1.20.5', '9.5'], // Java 21
    ['1.18', '9.1'],   // Java 17
    ['1.17', '9.0']    // Java 16
]
// Minecraft is no longer obfuscated since 26.1. Older Quilts stop there, this one was seen to start.
const QUILT_FOR_26 = '0.30.0-beta.5'
const STATE = 'fabric-loader.json'
const VERSION = /^[\w.+-]+$/
// Properties and plain on/off switches. Other options can run programs or load agents.
const JVM_ARGUMENT = /^(-D|-XX:[+-]\w+$)/

const newer = (version, than) => matches(version, `>${than}`) === true
const sha1 = data => crypto.createHash('sha1').update(data).digest('hex')

/** Whether an entry of a loader site's list can start a Minecraft version. */
function canStart(type, gameVersion, { loader, launcherMeta }){
    if(type === 'quilt' && mcVersionAtLeast('26.1', gameVersion) && newer(QUILT_FOR_26, loader?.version)) return false
    const needed = ASM_FOR.find(([minecraft]) => mcVersionAtLeast(minecraft, gameVersion))?.[1]
    const asm = Object.values(launcherMeta?.libraries ?? {}).flat().find(l => l?.name?.startsWith('org.ow2.asm:asm:'))?.name.split(':')[2]
    return !needed || !asm || !newer(needed, asm)
}

/** Where Maven keeps group:artifact:version. */
function libraryPath(name, unsafe){
    const parts = /^([\w.-]+):([\w.-]+):([\w.+-]+)$/.exec(name)
    if(!parts || name.includes('..')) throw unsafe('a library name')
    const [, group, artifact, version] = parts
    return `${group.replaceAll('.', '/')}/${artifact}/${version}/${artifact}-${version}.jar`
}

function get(request, userAgent, url){
    const offline = err => { throw new ModrinthError('offline', err.message) }
    return patiently(async () => {
        const res = await request(new URL(url), { method: 'GET', headers: { 'User-Agent': userAgent } }).catch(offline)
        if(res.statusCode !== 200){
            res.resume()
            throw Object.assign(new Error(`${url} answered ${res.statusCode}.`), { statusCode: res.statusCode, headers: res.headers })
        }
        return Buffer.concat(await res.toArray().catch(offline))
    })
}

function createClient({ userAgent, request = httpsRequest, type = 'fabric' }){
    const { name: loaderName, meta, artifact, mainClass: expectedMain, hosts } = LOADERS[type]
    const unsafe = what => new Error(`${loaderName} sent ${what} that was not expected.`)
    const json = async url => JSON.parse((await get(request, userAgent, url)).toString('utf8'))
    const known = new Map()

    return {
        /** The loaders that can start a Minecraft version, newest first. Empty when there are none. */
        async versions(gameVersion){
            if(!known.has(gameVersion)){
                const list = await json(`${meta}/${encodeURIComponent(gameVersion)}`).catch(err => {
                    // An unsupported release is refused, not answered with an empty list.
                    if(err.statusCode === 400 || err.statusCode === 404) return []
                    throw err
                })
                known.set(gameVersion, list
                    .filter(entry => canStart(type, gameVersion, entry))
                    // Quilt marks no version as stable, its test versions say so in the number.
                    .map(({ loader }) => ({ version: String(loader?.version), stable: loader?.stable ?? !String(loader?.version).includes('-') }))
                    .filter(entry => VERSION.test(entry.version))
                    .sort((a, b) => newer(a.version, b.version) ? -1 : newer(b.version, a.version) ? 1 : 0))
            }
            return known.get(gameVersion)
        },

        /** The newest stable loader for a Minecraft version. */
        async latest(gameVersion){
            const version = (await this.versions(gameVersion)).find(entry => entry.stable)?.version
            if(!version) throw unsafe('a version list')
            return version
        },

        /** Install the loader of a version that has no pack of its own, unless it is already there. */
        async ensure(options){
            const { instanceDir, libraryDir, gameVersion, version } = options
            if(!installed(instanceDir, libraryDir, gameVersion, version)) await this.install(options)
        },

        /**
         * Download a loader with its libraries and use it for this instance from now on.
         * The pack's own files stay where they are.
         */
        async install({ instanceDir, libraryDir, gameVersion, version }){
            const profile = await json(`${meta}/${encodeURIComponent(gameVersion)}/${encodeURIComponent(version)}/profile/json`)
            const { id, mainClass, libraries, arguments: args = {} } = profile
            const jvm = args.jvm ?? []
            if(!VERSION.test(id ?? '') || !expectedMain.test(mainClass ?? '')) throw unsafe('a profile')
            if(args.game?.length || !jvm.every(a => typeof a === 'string' && JVM_ARGUMENT.test(a))) throw unsafe('a start option')
            if(!libraries?.some(l => l.name === `${artifact}:${version}`)) throw unsafe('a library list')

            const files = []
            for(const { name, url, sha1: listed } of libraries){
                if(!hosts.includes(url)) throw unsafe('a download address')
                const relative = libraryPath(name, unsafe)
                const file = path.join(libraryDir, relative)
                // Where the profile carries no checksum, Maven keeps one next to every file.
                const expected = listed ?? (await get(request, userAgent, `${url}${relative}.sha1`)).toString('utf8').trim()
                if(!fs.existsSync(file) || sha1(await fs.readFile(file)) !== expected){
                    const data = await get(request, userAgent, url + relative)
                    if(sha1(data) !== expected) throw new Error(`${name} arrived damaged.`)
                    await fs.outputFile(`${file}.part`, data)
                    await fs.rename(`${file}.part`, file)
                }
                files.push({ name, path: relative })
            }

            // Written last: until then the pack's loader is what starts.
            const state = path.join(instanceDir, STATE)
            await fs.outputJson(`${state}.tmp`, {
                minecraft: gameVersion, version,
                manifest: { id, mainClass, arguments: { game: [], jvm } },
                libraries: files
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
    const state = read(instanceDir, libraryDir, gameVersion)
    return state && newer(state.version, packVersion) ? state : null
}

/** The loader a version without a pack was given, if all of it is here. */
function installed(instanceDir, libraryDir, gameVersion, version){
    const state = read(instanceDir, libraryDir, gameVersion)
    return state?.version === version ? state : null
}

function read(instanceDir, libraryDir, gameVersion){
    let state
    try {
        state = fs.readJsonSync(path.join(instanceDir, STATE))
    } catch(_) {
        return null
    }
    if(state.minecraft !== gameVersion) return null
    return state.libraries.every(l => fs.existsSync(path.join(libraryDir, l.path))) ? state : null
}

/** The classpath entries of an active loader, by group and artifact like the pack's own. */
function classpath(state, libraryDir){
    return Object.fromEntries(state.libraries.map(l => [l.name.split(':').slice(0, 2).join(':'), path.join(libraryDir, l.path)]))
}

const revert = instanceDir => fs.remove(path.join(instanceDir, STATE))

module.exports = { createClient, active, installed, classpath, newer, revert, get }
