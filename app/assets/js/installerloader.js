// NeoForge and Forge for the player's own versions. Each comes as an installer jar that builds the
// game into a Minecraft folder, and the common folder is laid out as one. Forge asks launchers not to
// download its installer, so the player fetches that one and hands it over.
const crypto = require('crypto')
const fs     = require('fs-extra')
const os     = require('os')
const path   = require('path')
const { spawn } = require('child_process')
const StreamZip = require('node-stream-zip')
const { mcVersionAtLeast } = require('helios-core/common')

const { httpsRequest } = require('./modrinth')
const { get, newer } = require('./fabricloader')

const NEOFORGE_LIST = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge'
const NEOFORGE_MAVEN = 'https://maven.neoforged.net/releases/net/neoforged/neoforge/'
const FORGE_PROMOTIONS = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json'
const FORGE_MAVEN = 'https://maven.minecraftforge.net/net/minecraftforge/forge/'
const OLDEST_FORGE = '1.7.10'
// Never only dots, these name folders.
const VERSION = /^(?!\.+$)[\w.+-]+$/
// Where the libraries of the older Forge installers come from.
const MOJANG_LIBRARIES = 'https://libraries.minecraft.net/'
const FORGE_LIBRARIES = 'https://maven.minecraftforge.net/'
const RELEASE = /^\d+\.\d+(\.\d+)?$/
const FORGE_ID = /^(\d+\.\d+(?:\.\d+)?)-forge-([\w.+-]+)$/
// Left beside the version file once the installer has finished, it writes that file early on.
const DONE = 'installed'

const LOADERS = {
    neoforge: {
        id: (_, version) => `neoforge-${version}`,
        url: (_, version) => `${NEOFORGE_MAVEN}${version}/neoforge-${version}-installer.jar`,
        fetched: true
    },
    forge: {
        id: (minecraft, version) => `${minecraft}-forge-${version}`,
        url: (minecraft, version) => `${FORGE_MAVEN}${minecraft}-${version}/forge-${minecraft}-${version}-installer.jar`
    }
}

const sha1 = data => crypto.createHash('sha1').update(data).digest('hex')
const fileSha1 = async file => fs.existsSync(file) ? sha1(await fs.readFile(file)) : null
const fault = (code, details) => Object.assign(new Error(code), { code, details })

async function readProfile(file){
    const zip = new StreamZip.async({ file })
    try {
        return JSON.parse(await zip.entryData('install_profile.json'))
    } catch(_) {
        throw fault('notInstaller')
    } finally {
        await zip.close().catch(() => {})
    }
}

/** The Minecraft and Forge versions an installer is for. The ones before 1.12.2 name them another way. */
function forgeBuild(profile){
    if(!profile.install) return FORGE_ID.exec(profile.version)?.slice(1) ?? []
    const { path: coordinate = '', minecraft } = profile.install
    const full = coordinate.startsWith('net.minecraftforge:forge:') ? coordinate.split(':')[2] : ''
    const version = full.startsWith(`${minecraft}-`) ? full.slice(minecraft.length + 1) : ''
    // Nothing has checked the file yet, and its Minecraft version is shown when it is the wrong one.
    return RELEASE.test(minecraft) && VERSION.test(version) ? [minecraft, version] : []
}

/** Where a library sits in its repository, from its group:artifact:version name. */
function mavenPath(name){
    const parts = String(name).split(':')
    if(parts.length !== 3 || !parts.every(part => VERSION.test(part))) throw new Error(`Unexpected library ${name}.`)
    const [group, artifact, version] = parts
    return `${group.replaceAll('.', '/')}/${artifact}/${version}/${artifact}-${version}.jar`
}

/** NeoForge numbers its builds after the game: 1.21.4 has 21.4.x, 26.2 has 26.2.0.x. */
function neoForgePrefix(minecraft){
    const parts = minecraft.split('.')
    return parts[0] === '1' ? `${parts[1]}.${parts[2] ?? 0}.` : `${[...parts, '0'].slice(0, 3).join('.')}.`
}

function runInstaller(java, args){
    // The installer writes its log into the folder it is started in.
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'loader-installer-'))
    return new Promise((resolve, reject) => {
        const child = spawn(java, args, { cwd })
        let tail = ''
        const keep = data => tail = (tail + data).slice(-2000)
        child.stdout.on('data', keep)
        child.stderr.on('data', keep)
        child.on('error', reject)
        child.on('close', code => code === 0 ? resolve() : reject(new Error(`The installer stopped with code ${code}.\n${tail}`)))
    }).finally(() => fs.remove(cwd))
}

/** The installed version file, when the installer finished and every library it lists is here. */
function installed(commonDir, id){
    const dir = path.join(commonDir, 'versions', id)
    let version
    try {
        fs.accessSync(path.join(dir, DONE))
        version = fs.readJsonSync(path.join(dir, `${id}.json`))
    } catch(_) {
        return null
    }
    return Object.values(classpath(version, path.join(commonDir, 'libraries'))).every(file => fs.existsSync(file)) ? version : null
}

/** The classpath entries of an installed loader, by group and artifact like Mojang's, so its copy wins. */
function classpath(version, libraryDir){
    return Object.fromEntries(version.libraries.filter(l => l.downloads?.artifact?.path).map(l => {
        const [group, artifact, , classifier] = l.name.split(':')
        return [[group, artifact, classifier].filter(Boolean).join(':'), path.join(libraryDir, l.downloads.artifact.path)]
    }))
}

const installerFile = (commonDir, type, minecraft, version) => path.join(commonDir, 'installers', path.basename(LOADERS[type].url(minecraft, version)))

/** The folders an installed build uses. Throws when its installer, which names some of them, cannot be read. */
async function foldersOf(commonDir, type, minecraft, version){
    const dir = path.join(commonDir, 'versions', LOADERS[type].id(minecraft, version))
    if(!await fs.pathExists(path.join(dir, DONE))) return [dir]
    const libraries = path.join(commonDir, 'libraries')
    const manifest = await fs.readJson(path.join(dir, `${path.basename(dir)}.json`))
    const profile = await readProfile(installerFile(commonDir, type, minecraft, version))
    // The loader finds some of its files by itself. Only the installer lists those, as "[group:artifact:version:classifier@type]".
    const names = [
        ...(profile.libraries ?? []).map(library => library.name),
        ...Object.values(profile.data ?? {}).map(({ client }) => /^\[(.+)\]$/.exec(client)?.[1]).filter(Boolean)
    ]
    return [
        dir,
        ...Object.values(classpath(manifest, libraries)).map(file => path.dirname(file)),
        ...names.map(name => {
            const [group, artifact, number] = name.split('@')[0].split(':')
            return path.join(libraries, ...group.split('.'), artifact, number)
        })
    ]
}

function createClient({ userAgent, type, request = httpsRequest, run = runInstaller }){
    const { id, url, fetched } = LOADERS[type]
    const text = async address => (await get(request, userAgent, address)).toString('utf8')
    let listed

    /** The checksum published beside an installer. */
    async function published(address){
        const sum = (await text(`${address}.sha1`)).trim()
        if(!/^[\da-f]{40}$/.test(sum)) throw fetched ? new Error('NeoForge sent a checksum that was not expected.') : fault('mismatch')
        return sum
    }

    async function fetchLibrary(lib, file, to){
        const base = (lib.url || MOJANG_LIBRARIES).replace(/^https?:\/\/files\.minecraftforge\.net\/maven\//, FORGE_LIBRARIES)
        if(base !== MOJANG_LIBRARIES && base !== FORGE_LIBRARIES) throw new Error(`Forge names a library host that was not expected: ${base}`)
        const sums = lib.checksums ?? [(await text(`${base}${file}.sha1`)).trim()]
        if(sums.includes(await fileSha1(to))) return
        const data = await get(request, userAgent, base + file)
        if(!sums.includes(sha1(data))) throw new Error(`${lib.name} arrived damaged.`)
        await fs.outputFile(`${to}.part`, data)
        await fs.rename(`${to}.part`, to)
    }

    /**
     * Forge installers before 1.12.2 cannot install a client by themselves. They list what the
     * Mojang launcher would fetch, so that is done here.
     */
    async function installOld(installer, { install, versionInfo }, commonDir, name){
        const libraries = []
        for(const lib of versionInfo.libraries){
            // Marked for the server only.
            if(lib.clientreq === false) continue
            const file = mavenPath(lib.name)
            const to = path.join(commonDir, 'libraries', file)
            if(lib.name === install.path){
                // Forge itself comes inside the installer.
                const zip = new StreamZip.async({ file: installer })
                try {
                    await fs.outputFile(to, await zip.entryData(install.filePath))
                } finally {
                    await zip.close()
                }
            } else {
                await fetchLibrary(lib, file, to)
            }
            libraries.push({ name: lib.name, downloads: { artifact: { path: file } } })
        }
        const { mainClass, minecraftArguments } = versionInfo
        await fs.outputJson(path.join(commonDir, 'versions', name, `${name}.json`), { id: name, mainClass, minecraftArguments, libraries })
    }

    return {
        /** Builds for a Minecraft version, newest first. Empty when there are none. */
        async versions(gameVersion){
            listed ??= JSON.parse(await text(type === 'forge' ? FORGE_PROMOTIONS : NEOFORGE_LIST))
            let found
            if(type === 'forge'){
                // Only the builds Forge puts forward. The player's installer decides which one it is.
                found = mcVersionAtLeast(OLDEST_FORGE, gameVersion)
                    ? [...new Set([listed.promos[`${gameVersion}-recommended`], listed.promos[`${gameVersion}-latest`]].filter(Boolean))]
                    : []
            } else {
                const prefix = neoForgePrefix(gameVersion)
                found = listed.versions.filter(v => v.startsWith(prefix)).sort((a, b) => newer(a, b) ? -1 : newer(b, a) ? 1 : 0)
            }
            return found.filter(v => VERSION.test(v)).map(version => ({ version, stable: !version.includes('-') }))
        },

        /** Whether the installer of this build is here already. */
        hasInstaller: ({ commonDir, gameVersion, version }) => fs.existsSync(installerFile(commonDir, type, gameVersion, version)),

        /**
         * Keep an installer the player downloaded, once it is the file Forge published.
         *
         * @returns {Promise<string>} The loader version it installs.
         */
        async importInstaller({ file, commonDir, gameVersion }){
            const [minecraft, version] = forgeBuild(await readProfile(file))
            if(!version) throw fault('notInstaller')
            if(minecraft !== gameVersion) throw fault('wrongMinecraft', { found: minecraft, wanted: gameVersion })
            const sum = await published(url(minecraft, version)).catch(err => {
                throw err.statusCode === 404 ? fault('mismatch') : err
            })
            if(await fileSha1(file) !== sum) throw fault('mismatch')
            const kept = installerFile(commonDir, type, minecraft, version)
            if(path.resolve(file) !== path.resolve(kept)) await fs.copy(file, kept)
            return version
        },

        /**
         * Run the installer of this build, unless it already has.
         *
         * @returns {Promise<Object>} The version file it wrote.
         */
        async ensure({ commonDir, gameVersion, version, java }){
            const name = id(gameVersion, version)
            const ready = installed(commonDir, name)
            if(ready) return ready

            const installer = installerFile(commonDir, type, gameVersion, version)
            const address = url(gameVersion, version)
            if(!fetched && !fs.existsSync(installer)) throw fault('installerMissing')
            // Checked every time, this file is about to be run.
            const sum = await published(address)
            if(await fileSha1(installer) !== sum){
                if(!fetched) throw fault('mismatch')
                const data = await get(request, userAgent, address)
                if(sha1(data) !== sum) throw new Error('The installer arrived damaged.')
                await fs.outputFile(`${installer}.part`, data)
                await fs.rename(`${installer}.part`, installer)
            }

            // The installers refuse a folder the Mojang launcher never touched.
            const profiles = path.join(commonDir, 'launcher_profiles.json')
            if(!await fs.pathExists(profiles)) await fs.outputJson(profiles, { profiles: {} })
            const dir = path.join(commonDir, 'versions', name)
            await fs.remove(path.join(dir, DONE))
            const profile = fetched ? null : await readProfile(installer)
            if(profile?.versionInfo) await installOld(installer, profile, commonDir, name)
            else await run(java, ['-Djava.awt.headless=true', '-jar', installer, '--installClient', commonDir])
            if(!await fs.pathExists(path.join(dir, `${name}.json`))) throw new Error(`The installer did not make ${name}.`)
            await fs.writeFile(path.join(dir, DONE), '')
            const done = installed(commonDir, name)
            if(!done) throw new Error('The installer left some files out.')
            return done
        }
    }
}

module.exports = { createClient, installed, classpath, foldersOf, neoForgePrefix }
