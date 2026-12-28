/**
 * Changes the skin and cape of the selected Microsoft account, and keeps the skins it wore.
 *
 * Node's https is used, since a page request to Mojang would be subject to CORS.
 */
const fs = require('fs-extra')
const http = require('http')
const https = require('https')
const path = require('path')
const StreamZip = require('node-stream-zip')
const { MicrosoftAuth } = require('helios-core/microsoft')

const AuthManager = require('./authmanager')
const ConfigManager = require('./configmanager')

const TIMEOUT_MS = 20000
// Far more than a skin or a profile ever needs.
const MAX_BYTES = 1024 * 1024
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const DEFAULT_SKIN = /^assets\/minecraft\/textures\/entity\/player\/(slim|wide)\/\w+\.png$/
const KEPT_SKIN = /^([0-9a-f]{1,64})-(slim|classic)\.png$/

exports.TEXTURE_ENDPOINT = 'https://textures.minecraft.net/texture'

/** An error whose reason names the text that explains it: 'refused', 'busy', 'signIn', 'offline' or 'notSkin'. */
const because = (reason, message = reason) => Object.assign(new Error(message), { reason })

function request(method, url, headers = {}, body){
    return new Promise((resolve, reject) => {
        const failed = err => reject(because('offline', err.message))
        const req = (url.startsWith('http:') ? http : https).request(url, { method, headers, timeout: TIMEOUT_MS }, res => {
            const chunks = []
            let size = 0
            res.on('data', chunk => {
                size += chunk.length
                if(size > MAX_BYTES) return req.destroy(new Error('The answer is too large.'))
                chunks.push(chunk)
            })
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }))
            res.on('error', failed)
        })
        req.on('timeout', () => req.destroy(new Error('Timed out.')))
        req.on('error', failed)
        req.end(body)
    })
}

/** Sends one change to Minecraft and stores the profile that comes back. */
async function change(method, route, type, body){
    const { uuid } = ConfigManager.getSelectedAccount()
    const session = await AuthManager.validateSelected()
    if(session !== 'valid') throw because(session === 'expired' ? 'signIn' : 'offline')
    const account = ConfigManager.getAuthAccount(uuid)
    const { status, body: answer } = await request(method, `${MicrosoftAuth.MC_PROFILE_ENDPOINT}/${route}`, {
        Authorization: `Bearer ${account.accessToken}`,
        ...(body && { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) })
    }, body)
    if(status !== 200){
        // The answer names the fault, and never holds the token.
        console.warn('Minecraft refused the change', status, answer.toString().slice(0, 300))
        throw because({ 400: 'refused', 401: 'signIn', 429: 'busy' }[status] ?? 'offline', `HTTP ${status}`)
    }
    let profile = null
    try {
        profile = JSON.parse(answer)
    } catch { /* Some changes are answered with nothing. */ }
    if(profile?.skins) AuthManager.keepProfile(account, profile)
    else await AuthManager.fetchMicrosoftAccountDetails(account)
}

/** Throws unless the data is a skin that Minecraft takes. */
exports.checkSkin = function(data){
    const isPng = data.length > 24 && data.subarray(0, 8).equals(PNG_SIGNATURE)
    if(!isPng || data.readUInt32BE(16) !== 64 || ![32, 64].includes(data.readUInt32BE(20))) throw because('notSkin')
    return data
}

exports.readSkin = async function(file){
    if((await fs.stat(file)).size > MAX_BYTES) throw because('notSkin')
    return exports.checkSkin(await fs.readFile(file))
}

/**
 * @param {Buffer} data The PNG.
 * @param {'slim'|'classic'} model How wide its arms are.
 */
exports.upload = function(data, model){
    const boundary = `----launcher${Date.now()}`
    const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="variant"\r\n\r\n${model}\r\n`
            + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="skin.png"\r\nContent-Type: image/png\r\n\r\n`),
        data,
        Buffer.from(`\r\n--${boundary}--\r\n`)
    ])
    return change('POST', 'skins', `multipart/form-data; boundary=${boundary}`, body)
}

exports.reset = () => change('DELETE', 'skins/active')

/** Puts on one of the account's capes, or none. */
exports.wearCape = id => id
    ? change('PUT', 'capes/active', 'application/json', JSON.stringify({ capeId: id }))
    : change('DELETE', 'capes/active')

/** @returns {Promise<Buffer>} The image of a skin or cape. */
exports.texture = async function(id){
    const { status, body } = await request('GET', `${exports.TEXTURE_ENDPOINT}/${id}`)
    if(status !== 200) throw because('offline', `HTTP ${status}`)
    return body
}

const skinsDir = () => path.join(ConfigManager.getLauncherDirectory(), 'skins')

/**
 * Keeps the skin an account wears, so it can be put on again after another one.
 *
 * @param {{url: string, variant: string}} skin An entry of a Minecraft profile.
 * @returns {Promise<{id: string, model: string, file: string}|null>} Null if it has no readable texture.
 */
exports.keep = async function(skin){
    const id = AuthManager.textureId(skin?.url)
    if(!id) return null
    const model = skin.variant === 'SLIM' ? 'slim' : 'classic'
    const file = path.join(skinsDir(), `${id}-${model}.png`)
    if(!await fs.pathExists(file)){
        await fs.outputFile(`${file}.partial`, exports.checkSkin(await exports.texture(id)))
        await fs.rename(`${file}.partial`, file)
    }
    return { id, model, file }
}

/**
 * The skin Minecraft gives an account that has none, from the newest downloaded version that holds the default skins.
 * The game picks it from the player's UUID, out of the slim ones by name and then the wide ones.
 *
 * @returns {Promise<{data: Buffer, model: string}|null>} Null if no such version is downloaded.
 */
exports.defaultSkin = async function(uuid){
    const versions = path.join(ConfigManager.getCommonDirectory(), 'versions')
    const jars = await Promise.all((await fs.readdir(versions).catch(() => [])).map(async name => {
        const file = path.join(versions, name, `${name}.jar`)
        return { file, at: (await fs.stat(file).catch(() => null))?.mtimeMs }
    }))
    // As Java's UUID.hashCode() does.
    const hash = uuid.replaceAll('-', '').match(/.{8}/g).reduce((sum, part) => sum ^ parseInt(part, 16), 0)
    for(const { file } of jars.filter(({ at }) => at).sort((a, b) => b.at - a.at)){
        const zip = new StreamZip.async({ file })
        try {
            const names = Object.keys(await zip.entries()).filter(name => DEFAULT_SKIN.test(name)).sort()
            if(names.length === 0) continue
            const name = names[(hash % names.length + names.length) % names.length]
            return { data: exports.checkSkin(await zip.entryData(name)), model: DEFAULT_SKIN.exec(name)[1] === 'slim' ? 'slim' : 'classic' }
        } catch(err) {
            console.warn('Could not read the default skins', file, err)
        } finally {
            await zip.close().catch(() => {})
        }
    }
    return null
}

/** The skins worn so far, newest first. */
exports.kept = async function(){
    const names = (await fs.readdir(skinsDir()).catch(() => [])).filter(name => KEPT_SKIN.test(name))
    const skins = await Promise.all(names.map(async name => {
        const [, id, model] = KEPT_SKIN.exec(name)
        const file = path.join(skinsDir(), name)
        return { id, model, file, at: (await fs.stat(file)).mtimeMs }
    }))
    return skins.sort((a, b) => b.at - a.at)
}
