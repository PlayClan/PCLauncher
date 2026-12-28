// Which Java runs a version. helios-core only takes Java of the computer's own kind. Releases before
// 1.19 have no ARM files for macOS and Windows, so there they run on an Intel Java. macOS needs
// Rosetta for that, Windows 11 runs Intel programs by itself.
const { execFile } = require('child_process')
const path = require('path')
const java = require('helios-core/java')
const { HashAlgo } = require('helios-core/dl')

const { httpsRequest } = require('./modrinth')

const CORRETTO = 'https://corretto.aws/downloads'
const MICROSOFT = 'https://aka.ms/download-jdk'

/** Whether this computer can run Intel programs. Apple Silicon needs Rosetta for that. */
exports.canRunIntel = async () => process.platform !== 'darwin' || new Promise(resolve => execFile('/usr/bin/arch', ['-x86_64', '/usr/bin/true'], err => resolve(!err)))

async function intelJvm(roots, major){
    const details = Object.entries(await java.resolveJvmSettings(roots))
        .filter(([, settings]) => ['x86_64', 'amd64'].includes(settings['os.arch']))
        .map(([root, settings]) => {
            const semver = java.parseJavaRuntimeVersion(settings['java.version'])
            return semver && { semver, semverStr: java.javaVersionToString(semver), vendor: settings['java.vendor'], path: root }
        })
        .filter(found => found?.semver.major === major)
    java.rankApplicableJvms(details)
    return details[0] ?? null
}

/** Follows redirects, which the latest download addresses answer with. */
async function ask(url, method, hops = 3){
    const res = await httpsRequest(new URL(url), { method, headers: { 'User-Agent': 'PlayClan-Launcher' } })
    if(res.statusCode >= 300 && res.statusCode < 400 && hops > 0){
        res.resume()
        return ask(new URL(res.headers.location, url), method, hops - 1)
    }
    if(res.statusCode !== 200) throw new Error(`${url} answered ${res.statusCode}.`)
    return res
}

/** Neither of helios-core's sources has every Java for Windows on ARM. */
async function latestWindowsArm(major, dataDir){
    const id = `microsoft-jdk-${major}-windows-aarch64.zip`
    const url = `${MICROSOFT}/${id}`
    const head = await ask(url, 'HEAD')
    head.resume()
    const [hash] = Buffer.concat(await (await ask(`${url}.sha256sum.txt`, 'GET')).toArray()).toString('utf8').trim().split(/\s+/)
    return { url, size: Number(head.headers['content-length']), id, hash, algo: HashAlgo.SHA256, path: path.join(dataDir, 'runtime', 'arm64', id) }
}

async function latestIntel(major, dataDir){
    const name = `amazon-corretto-${major}-x64-${process.platform === 'win32' ? 'windows-jdk.zip' : 'macos-jdk.tar.gz'}`
    const url = `${CORRETTO}/latest/${name}`
    const head = await ask(url, 'HEAD')
    head.resume()
    const sum = Buffer.concat(await (await ask(`${CORRETTO}/latest_checksum/${name}`, 'GET')).toArray()).toString('utf8').trim()
    // Kept apart from the Java of the computer's own kind.
    return { url, size: Number(head.headers['content-length']), id: name, hash: sum, algo: HashAlgo.MD5, path: path.join(dataDir, 'runtime', 'x64', name) }
}

/**
 * The three questions the launcher asks about Java. Each takes a version's effectiveJavaOptions,
 * where intel says it needs an Intel Java.
 */
exports.validate = (root, options) => options.intel
    ? intelJvm([root], options.suggestedMajor)
    : java.validateSelectedJvm(root, options.supported)

exports.discover = async (dataDir, options) => {
    if(!options.intel) return java.discoverBestJvmInstallation(dataDir, options.supported)
    const downloaded = new java.DirectoryBasedJavaDiscoverer([path.join(dataDir, 'runtime', 'x64')])
    return intelJvm([...new Set([...await java.getValidatableJavaPaths(dataDir), ...await downloaded.discover()])], options.suggestedMajor)
}

exports.latest = (dataDir, options) => {
    if(options.intel) return latestIntel(options.suggestedMajor, dataDir)
    if(process.platform === 'win32' && process.arch === 'arm64') return latestWindowsArm(options.suggestedMajor, dataDir)
    return java.latestOpenJDK(options.suggestedMajor, dataDir, options.distribution)
}

/** The kind of Java a version needs, as download pages name it. */
exports.arch = options => options.intel ? 'x64' : process.arch
