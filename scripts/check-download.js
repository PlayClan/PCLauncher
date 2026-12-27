// A download refused with "too many requests" is tried again. Run with: node scripts/check-download.js
const assert = require('assert')
const crypto = require('crypto')
const fs = require('fs-extra')
const http = require('http')
const os = require('os')
const path = require('path')

const { patiently, intoHelios } = require('../app/assets/js/patientdownload')
const { FullRepairReceiver } = require(path.join(path.dirname(require.resolve('helios-core/dl')), 'dl', 'receivers', 'FullRepairReceiver'))

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-download-'))

async function waiting(){
    const refused = headers => Object.assign(new Error('refused'), { statusCode: 429, headers })
    const run = async errors => {
        const waits = []
        let tries = 0
        const result = await patiently(async () => {
            tries++
            if(errors.length) throw errors.shift()
            return 'done'
        }, async ms => waits.push(Math.round(ms / 1000))).catch(err => err.message)
        return { result, tries, waits }
    }

    // Anything else fails at once.
    assert.deepStrictEqual(await run([Object.assign(new Error('gone'), { statusCode: 404 })]), { result: 'gone', tries: 1, waits: [] })
    // The wait the server names is kept, up to a minute. The fake clock never moves, so waits add up.
    assert.deepStrictEqual(await run([refused({ 'retry-after': '3' })]), { result: 'done', tries: 2, waits: [3] })
}

async function givingUp(){
    let tries = 0
    let clock = Date.now()
    const real = Date.now
    Date.now = () => clock
    try {
        const waits = []
        await assert.rejects(patiently(async () => {
            tries++
            throw Object.assign(new Error('refused'), { response: { statusCode: 429, headers: {} } })
        }, async ms => {
            waits.push(Math.round(ms / 1000))
            clock += ms
        }), /refused/)
        assert.deepStrictEqual([tries, waits], [6, [2, 5, 10, 20, 30]])
    } finally {
        Date.now = real
    }
}

// helios-core's own repair step, against a server that refuses each file once.
async function repairing(){
    const files = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`/${i}`, `file ${i}`]))
    const seen = new Set()
    const server = http.createServer((req, res) => {
        if(!seen.has(req.url)){
            seen.add(req.url)
            res.writeHead(429, { 'Retry-After': '1' }).end('slow down')
            return
        }
        res.writeHead(200, { 'Content-Length': files[req.url].length }).end(files[req.url])
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const sent = []
    process.send = message => sent.push(message)
    try {
        intoHelios()
        const receiver = new FullRepairReceiver()
        receiver.assets = Object.entries(files).map(([url, text]) => ({
            id: url,
            url: `http://127.0.0.1:${server.address().port}${url}`,
            path: path.join(tmp, url),
            size: text.length,
            algo: 'sha1',
            hash: crypto.createHash('sha1').update(text).digest('hex')
        }))
        await receiver.download()
        for(const [url, text] of Object.entries(files)) assert.strictEqual(fs.readFileSync(path.join(tmp, url), 'utf8'), text)
        // The launcher is told, to say why nothing moves.
        assert.ok(sent.some(message => message.response === 'serverBusy' && message.seconds === 1))
        assert.deepStrictEqual(sent.slice(-2), [{ response: 'downloadProgress', percent: 100 }, { response: 'downloadComplete' }])
    } finally {
        delete process.send
        server.close()
    }
}

// The reason shown to the player. A server's own words must never become it, the launcher shows it as HTML.
function reasons(){
    const PatientRepair = require('../app/assets/js/patientrepair')
    const real = '[ReceiverExecutor]: Receiver replied with Error during request (HTTP Response 500)\n'
    assert.strictEqual(PatientRepair.reason(real), 'Error during request (HTTP Response 500)')
    assert.strictEqual(PatientRepair.reason('Receiver replied with Request received no response (ENOTFOUND).'), 'Request received no response (ENOTFOUND).')
    assert.strictEqual(PatientRepair.reason('Receiver replied with Request timed out (5000ms).'), 'Request timed out (5000ms).')
    assert.strictEqual(PatientRepair.reason('Receiver replied with Read Error (ECONNRESET): aborted.'), 'Read Error (ECONNRESET)')
    assert.strictEqual(PatientRepair.reason(`HTTPError: Response code 500 (Receiver replied with <meta http-equiv="refresh">)\n${real}`), 'Error during request (HTTP Response 500)')
    assert.strictEqual(PatientRepair.reason('Receiver replied with <b>anything</b>'), undefined)
}

async function main(){
    reasons()
    await waiting()
    // Its waits are still booked on the real clock.
    await new Promise(resolve => setTimeout(resolve, 3100))
    await repairing()
    // Last, its pretend clock leaves a long wait booked.
    await givingUp()
    console.log('check-download passed')
}

main()
    .catch(err => {
        console.error(err)
        process.exitCode = 1
    })
    .finally(() => fs.remove(tmp))
