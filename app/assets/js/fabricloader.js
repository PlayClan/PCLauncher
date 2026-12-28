// Fabric and Quilt loaders from their own servers, https://meta.fabricmc.net/ and https://meta.quiltmc.org/.
// A newer Fabric Loader than a pack ships, or the loader of one of the player's own versions.
// What they send decides how Java is started, so it is checked before any of it is used.
const crypto = require('crypto')
const fs     = require('fs-extra')
const path   = require('path')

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
// Fabric's own mod library names the oldest loader it runs on, for each Minecraft version.
const FABRIC_API = 'https://maven.fabricmc.net/net/fabricmc/fabric-api/fabric-api/maven-metadata.xml'
const FABRIC_API_SOURCE = 'https://raw.githubusercontent.com/FabricMC/fabric-api'
const STATE = 'fabric-loader.json'
const VERSION = /^[\w.+-]+$/
// Properties and plain on/off switches. Other options can run programs or load agents.
const JVM_ARGUMENT = /^(-D|-XX:[+-]\w+$)/

const newer = (version, than) => matches(version, `>${than}`) === true
const sha1 = data => crypto.createHash('sha1').update(data).digest('hex')

/** The Mixin library of an entry in a loader site's list. */
const mixinOf = ({ launcherMeta }) =>
    Object.values(launcherMeta?.libraries ?? {}).flat().find(l => l?.name?.startsWith('net.fabricmc:sponge-mixin:'))?.name.split(':')[2]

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

    // Both sites list every loader for every Minecraft version, also those too old for it.
    const listed = (site, gameVersion) => json(`${site}/${encodeURIComponent(gameVersion)}`).catch(err => {
        // An unsupported release is refused, not answered with an empty list.
        if(err.statusCode === 400 || err.statusCode === 404) return []
        throw err
    })

    /** The Fabric loaders the newest Fabric API for a Minecraft version accepts, like ">=0.20.0". Null when nobody says. */
    async function neededFabric(gameVersion){
        try {
            const list = (await get(request, userAgent, FABRIC_API)).toString('utf8')
            const builds = [...list.matchAll(/<version>([^<]+)<\/version>/g)].map(([, version]) => version)
            // Up to 1.18 one build served a release and its hotfixes, under the name of the first.
            const newest = [gameVersion, gameVersion.replace(/\.\d+$/, '')]
                .map(game => builds.findLast(version => version.endsWith(`+${game}`))).find(Boolean)
            if(!newest) return null
            const { depends } = await json(`${FABRIC_API_SOURCE}/${encodeURIComponent(newest)}/src/main/resources/fabric.mod.json`)
            return depends.fabricloader ?? null
        } catch(err) {
            console.warn(`Could not ask which loader Minecraft ${gameVersion} needs`, err)
            return null
        }
    }

    async function fitting(list, gameVersion, needed){
        const fits = entry => matches(entry.loader?.version, needed) === true
        if(type === 'fabric') return list.filter(fits)
        // Quilt is built on a Fabric loader and shares its Mixin, which tells how new that one is.
        // Quilt can be behind Fabric, then its newest are the best there is.
        const oldestFirst = entries => entries.map(mixinOf).filter(Boolean).sort((a, b) => newer(b, a) ? -1 : newer(a, b) ? 1 : 0)
        const newest = oldestFirst(list).at(-1)
        const wanted = oldestFirst((await listed(LOADERS.fabric.meta, gameVersion)).filter(fits))[0] ?? newest
        const floor = newer(wanted, newest) ? newest : wanted
        return list.filter(entry => mixinOf(entry) && !newer(floor, mixinOf(entry)))
    }

    return {
        /** The loaders fit for a Minecraft version, newest first. Empty when there are none. */
        async versions(gameVersion){
            if(!known.has(gameVersion)){
                const [list, needed] = await Promise.all([listed(meta, gameVersion), neededFabric(gameVersion)])
                const fits = needed ? await fitting(list, gameVersion, needed) : []
                const entries = (fits.length ? fits : list)
                    // Quilt marks no version as stable, its test versions say so in the number.
                    .map(({ loader }) => ({ version: String(loader?.version), stable: loader?.stable ?? !String(loader?.version).includes('-') }))
                    .filter(entry => VERSION.test(entry.version))
                    .sort((a, b) => newer(a.version, b.version) ? -1 : newer(b.version, a.version) ? 1 : 0)
                // Without an answer only the newest is sure to fit. It is asked again next time.
                if(!fits.length) return entries.filter(entry => entry.stable).slice(0, 1)
                known.set(gameVersion, entries)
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
