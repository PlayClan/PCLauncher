// A failed sign-in renewal says why it failed. Every endpoint is a local fake. Run with: node scripts/check-auth.js
const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const Module = require('module')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-auth-'))
process.env.HOME = process.env.APPDATA = tmp
const load = Module._load
Module._load = function(request, ...rest){
    return request === '@electron/remote' ? { app: { getPath: () => tmp } } : load.call(this, request, ...rest)
}

const { MicrosoftAuth, MicrosoftErrorCode } = require('helios-core/microsoft')
const ConfigManager = require('../app/assets/js/configmanager')
const AuthManager = require('../app/assets/js/authmanager')

const xbox = { Token: 'fake', DisplayClaims: { xui: [{ uhs: 'fake' }] } }
const answers = {
    '/token': [200, { access_token: 'fake', refresh_token: 'fake', expires_in: 3600 }],
    '/xbl': [200, xbox],
    '/xsts': [200, xbox],
    '/mc': [200, { access_token: 'fake', expires_in: 86400 }],
    '/profile': [200, { id: 'id', name: 'name' }]
}
let failing = {}
const server = http.createServer((req, res) => {
    const [status, body] = failing[req.url] ?? answers[req.url]
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
})

server.listen(0, '127.0.0.1', async () => {
    const base = `http://127.0.0.1:${server.address().port}`
    Object.assign(MicrosoftAuth, {
        TOKEN_ENDPOINT: `${base}/token`, XBL_AUTH_ENDPOINT: `${base}/xbl`, XSTS_AUTH_ENDPOINT: `${base}/xsts`,
        MC_AUTH_ENDPOINT: `${base}/mc`, MC_PROFILE_ENDPOINT: `${base}/profile`
    })
    ConfigManager.load()
    const EXPIRED = -1, AN_HOUR = 3600000
    for(const [name, broken, timeLeft, expected] of [
        ['a working renewal', {}, EXPIRED, 'valid'],
        ['a revoked sign-in', { '/token': [400, { error: 'invalid_grant' }] }, EXPIRED, 'expired'],
        ['a broken service', { '/mc': [400, {}] }, EXPIRED, 'offline'],
        ['no Xbox profile', { '/xsts': [401, { XErr: 2148916233 }] }, EXPIRED, MicrosoftErrorCode.NO_XBOX_ACCOUNT],
        ['a child account', { '/xsts': [401, { XErr: 2148916238 }] }, EXPIRED, MicrosoftErrorCode.UNDER_18],
        ['no Minecraft profile', { '/profile': [404, {}] }, EXPIRED, MicrosoftErrorCode.NO_PROFILE],
        ['a child account with time left', { '/xsts': [401, { XErr: 2148916238 }] }, AN_HOUR, 'valid']
    ]){
        failing = broken
        ConfigManager.addMicrosoftAuthAccount('id', 'fake', 'name', Date.now() + timeLeft, 'fake', 'fake', 0)
        assert.strictEqual(await AuthManager.validateSelected(), expected, name)
    }
    server.close()
    fs.rmSync(tmp, { recursive: true, force: true })
    console.log('Sign-in checks passed.')
})
