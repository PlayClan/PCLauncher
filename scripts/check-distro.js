// The version list when its server answers, stalls or is gone. Run with: node scripts/check-distro.js
const assert = require('assert')
const fs = require('fs-extra')
const http = require('http')
const os = require('os')
const path = require('path')
const Module = require('module')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-distro-'))
process.env.HOME = process.env.APPDATA = tmp
const load = Module._load
Module._load = function(request, ...rest){
    if(request === '@electron/remote') return { app: { getPath: () => tmp } }
    return load.call(this, request, ...rest)
}
const { DistroAPI } = require('../app/assets/js/distromanager')

const list = version => ({ version, servers: [] })
const state = () => [DistroAPI.savedInUse, DistroAPI.remoteUnavailable]
const pull = async () => (await DistroAPI._loadDistributionNullable())?.version

async function main(){
    // Sends half of the list, and the rest when it is told to.
    let release = null
    let stall = false
    const server = http.createServer((_req, res) => {
        const body = JSON.stringify(list(stall ? 'late' : 'fresh'))
        res.setHeader('Content-Length', body.length)
        if(!stall) return res.end(body)
        res.write(body.slice(0, 5))
        release = () => res.end(body.slice(5))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    DistroAPI.remoteUrl = `http://127.0.0.1:${server.address().port}`
    DistroAPI.timeLimit = 300
    DistroAPI.timeLimitUnsaved = 900

    // Nothing is saved yet, so a slow server gets longer.
    stall = true
    const first = pull()
    setTimeout(() => release(), 600)
    assert.strictEqual(await first, 'late')
    assert.deepStrictEqual(state(), [false, false])

    stall = false
    assert.strictEqual(await pull(), 'fresh')
    assert.deepStrictEqual(state(), [false, false])

    stall = true
    assert.strictEqual(await pull(), 'fresh', 'the saved copy')
    assert.deepStrictEqual(state(), [true, false], 'slow is not unavailable')
    release()
    for(let i = 0; i < 40 && (await DistroAPI.pullLocal())?.version !== 'late'; i++) await new Promise(resolve => setTimeout(resolve, 50))
    assert.strictEqual((await DistroAPI.pullLocal()).version, 'late', 'a late list is there for the next load')

    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    DistroAPI.timeLimit = 20000
    assert.strictEqual(await pull(), 'late')
    assert.deepStrictEqual(state(), [true, true])

    // Neither a server nor a copy.
    await fs.emptyDir(tmp)
    assert.strictEqual(await pull(), undefined)
    assert.deepStrictEqual(state(), [false, true])
}

main().then(() => console.log('check-distro passed'), err => {
    console.error(err)
    process.exitCode = 1
}).finally(() => {
    fs.removeSync(tmp)
    // On Node 24, got throws from a retry timer a second after it reported a refused connection.
    process.exit()
})
