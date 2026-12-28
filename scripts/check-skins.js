// Skins and capes are changed with the right requests, and worn skins are kept. Every endpoint is a local fake. Run with: node scripts/check-skins.js
const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const Module = require('module')
const AdmZip = require('adm-zip')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-skins-'))
process.env.HOME = process.env.APPDATA = tmp
const load = Module._load
Module._load = function(request, ...rest){
    return request === '@electron/remote' ? { app: { getPath: () => tmp }, safeStorage: { isEncryptionAvailable: () => false } } : load.call(this, request, ...rest)
}
console.warn = () => {}

const { MicrosoftAuth } = require('helios-core/microsoft')
const ConfigManager = require('../app/assets/js/configmanager')
const AuthManager = require('../app/assets/js/authmanager')
const Skins = require('../app/assets/js/skins')

// Worked out with Java: Math.floorMod(UUID.fromString(uuid).hashCode(), 18).
const JAVA_PICKS = [['ec561538-f3fd-461d-aff5-086b22154bce', 4], ['00000000-0000-0000-0000-000000000001', 1], ['ffffffff-0000-4000-8000-000000000000', 15], ['12345678-9abc-4def-8123-456789abcdef', 5]]

const png = (width, height) => {
    const data = Buffer.alloc(60)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data)
    data.writeUInt32BE(width, 16)
    data.writeUInt32BE(height, 20)
    return data
}
const profile = (id, variant) => ({
    id: 'id', name: 'name',
    skins: [{ state: 'ACTIVE', url: `http://textures.minecraft.net/texture/${id}`, variant }],
    capes: [{ id: 'cape-1', state: 'ACTIVE', alias: 'Migrator', url: 'http://textures.minecraft.net/texture/cc' }]
})

let answer
const asked = []
const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => {
        asked.push({ line: `${req.method} ${req.url}`, headers: req.headers, body: Buffer.concat(chunks) })
        if(req.url.startsWith('/texture/')) return res.end(png(64, 64))
        const [status, body] = req.url === '/profile/namechange' ? [404, {}] : answer
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(body && JSON.stringify(body))
    })
})

server.listen(0, '127.0.0.1', async () => {
    try {
        const base = `http://127.0.0.1:${server.address().port}`
        MicrosoftAuth.MC_PROFILE_ENDPOINT = `${base}/profile`
        Skins.TEXTURE_ENDPOINT = `${base}/texture`
        ConfigManager.load()
        const later = Date.now() + 24 * 3600000
        const account = ConfigManager.addMicrosoftAuthAccount('uuid', 'token', 'name', later, 'ms', 'refresh', later)

        // The model and the untouched image are sent, and the new look is known at once.
        assert.strictEqual(AuthManager.pictureId(account), 'uuid')
        answer = [200, profile('ab12', 'SLIM')]
        await Skins.upload(png(64, 64), 'slim')
        const upload = asked.at(-1)
        assert.strictEqual(upload.line, 'POST /profile/skins')
        assert.strictEqual(upload.headers.authorization, 'Bearer token')
        const form = await new Response(upload.body, { headers: { 'content-type': upload.headers['content-type'] } }).formData()
        assert.strictEqual(form.get('variant'), 'slim')
        assert.deepStrictEqual(Buffer.from(await form.get('file').arrayBuffer()), png(64, 64))
        assert.strictEqual(AuthManager.pictureId(account), 'ab12')
        assert.strictEqual(ConfigManager.getAuthAccount('uuid').details.skinModel, 'SLIM')

        await Skins.wearCape('cape-1')
        assert.deepStrictEqual([asked.at(-1).line, asked.at(-1).body.toString()], ['PUT /profile/capes/active', '{"capeId":"cape-1"}'])
        await Skins.wearCape(null)
        assert.strictEqual(asked.at(-1).line, 'DELETE /profile/capes/active')
        await Skins.reset()
        assert.strictEqual(asked.at(-1).line, 'DELETE /profile/skins/active')

        // A refused change says why and leaves the known look alone.
        for(const [status, reason] of [[400, 'refused'], [401, 'signIn'], [429, 'busy'], [500, 'offline']]){
            answer = [status, {}]
            await assert.rejects(Skins.reset(), { reason })
        }
        assert.strictEqual(AuthManager.pictureId(account), 'ab12')

        // Worn skins are downloaded once and only from Mojang's own address.
        const [worn] = profile('ab12', 'SLIM').skins
        asked.length = 0
        const kept = await Skins.keep(worn)
        await Skins.keep(worn)
        assert.strictEqual(asked.length, 1)
        assert.strictEqual(await Skins.keep({ ...worn, url: 'http://example.com/texture/ab12' }), null)
        assert.strictEqual(await Skins.keep({ ...worn, url: 'http://textures.minecraft.net/texture/../../x' }), null)
        assert.deepStrictEqual((await Skins.kept()).map(({ id, model, file }) => ({ id, model, file })), [kept])

        // Only an image that Minecraft takes gets that far.
        const file = path.join(tmp, 'file.png')
        for(const data of [png(128, 128), png(64, 48), Buffer.from('not an image, though long enough to be one'), Buffer.alloc(0)]){
            fs.writeFileSync(file, data)
            await assert.rejects(Skins.readSkin(file), { reason: 'notSkin' })
        }
        fs.writeFileSync(file, png(64, 32))
        await Skins.readSkin(file)

        // The default skin is the one Java's UUID.hashCode() leads to, from the newest version that has them.
        const pick = '12345678-9abc-4def-8123-456789abcdef'
        assert.strictEqual(await Skins.defaultSkin(pick), null)
        const addVersion = (name, images, at) => {
            const zip = new AdmZip()
            zip.addFile('other.txt', Buffer.from('x'))
            for(const [image, width] of images) zip.addFile(`assets/minecraft/textures/entity/player/${image}.png`, png(64, width))
            const jar = path.join(ConfigManager.getCommonDirectory(), 'versions', name, `${name}.jar`)
            fs.mkdirSync(path.dirname(jar), { recursive: true })
            fs.writeFileSync(jar, zip.toBuffer())
            fs.utimesSync(jar, at, at)
        }
        const people = ['alex', 'ari', 'efe', 'kai', 'makena', 'noor', 'steve', 'sunny', 'zuri']
        const all = ['wide', 'slim'].flatMap(model => people.map(name => `${model}/${name}`))
        const list = [...all].sort()
        for(const [uuid, index] of JAVA_PICKS){
            // Only the expected one is a 64x32 image, so it can be told apart.
            addVersion('new', all.map(name => [name, name === list[index] ? 32 : 64]), 1000)
            for(const id of [uuid, uuid.replaceAll('-', '')]){
                const found = await Skins.defaultSkin(id)
                assert.strictEqual(found.data.readUInt32BE(20), 32, uuid)
                assert.strictEqual(found.model, index < 9 ? 'slim' : 'classic')
            }
        }
        // Newer versions without them, or with a broken file, are passed over.
        addVersion('ancient', [], 2000)
        fs.mkdirSync(path.join(ConfigManager.getCommonDirectory(), 'versions', 'broken'))
        fs.writeFileSync(path.join(ConfigManager.getCommonDirectory(), 'versions', 'broken', 'broken.jar'), 'not a zip')
        assert(await Skins.defaultSkin(pick))

        server.close()
        server.closeAllConnections()
        await assert.rejects(Skins.reset(), { reason: 'offline' })
        console.log('Skin checks passed.')
    } catch(err) {
        process.exitCode = 1
        console.error(err)
    } finally {
        fs.rmSync(tmp, { recursive: true })
        process.exit()
    }
})
