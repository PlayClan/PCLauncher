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
// Older Forge installers build a different kind of game.
const OLDEST_FORGE = '1.13'
const VERSION = /^[\w.+-]+$/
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

function createClient({ userAgent, type, request = httpsRequest, run = runInstaller }){
    const { id, url, fetched } = LOADERS[type]
    const text = async address => (await get(request, userAgent, address)).toString('utf8')
    const installerFile = (commonDir, minecraft, version) => path.join(commonDir, 'installers', path.basename(url(minecraft, version)))
    let listed

    /** The checksum published beside an installer. */
    async function published(address){
        const sum = (await text(`${address}.sha1`)).trim()
        if(!/^[\da-f]{40}$/.test(sum)) throw fetched ? new Error('NeoForge sent a checksum that was not expected.') : fault('mismatch')
        return sum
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

        /**
         * Keep an installer the player downloaded, once it is the file Forge published.
         *
         * @returns {Promise<string>} The loader version it installs.
         */
        async importInstaller({ file, commonDir, gameVersion }){
            let profile
            const zip = new StreamZip.async({ file })
            try {
                profile = JSON.parse(await zip.entryData('install_profile.json'))
            } catch(_) {
                throw fault('notInstaller')
            } finally {
                await zip.close().catch(() => {})
            }
            const [, minecraft, version] = FORGE_ID.exec(profile.version) ?? []
            if(!version) throw fault('notInstaller')
            if(minecraft !== gameVersion) throw fault('wrongMinecraft', { found: minecraft, wanted: gameVersion })
            const sum = await published(url(minecraft, version)).catch(err => {
                throw err.statusCode === 404 ? fault('mismatch') : err
            })
            if(await fileSha1(file) !== sum) throw fault('mismatch')
            const kept = installerFile(commonDir, minecraft, version)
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

            const installer = installerFile(commonDir, gameVersion, version)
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
            await run(java, ['-Djava.awt.headless=true', '-jar', installer, '--installClient', commonDir])
            if(!await fs.pathExists(path.join(dir, `${name}.json`))) throw new Error(`The installer did not make ${name}.`)
            await fs.writeFile(path.join(dir, DONE), '')
            const done = installed(commonDir, name)
            if(!done) throw new Error('The installer left some files out.')
            return done
        }
    }
}

module.exports = { createClient, installed, classpath }
