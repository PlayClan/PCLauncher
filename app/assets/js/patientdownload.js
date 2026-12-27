// A server that answers "too many requests" (429) wants to be asked again later. helios-core gives
// up at once, so the downloads here wait and try again.
const path = require('path')
const { downloadFile } = require('helios-core/dl')

// Seconds before each new try, when the server does not say.
const WAITS = [2, 5, 10, 20, 30]
const LONGEST_WAIT = 60
const AT_A_TIME = 15

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
// Shared, so one refusal also holds back the downloads that have not started yet.
let resumeAt = 0

async function patiently(task, wait = sleep){
    for(let attempt = 0;; attempt++){
        const held = resumeAt - Date.now()
        if(held > 0) await wait(held)
        try {
            return await task()
        } catch(err) {
            const answer = err.response ?? err
            if(answer.statusCode !== 429 || attempt === WAITS.length) throw err
            const asked = Number(answer.headers?.['retry-after'])
            const seconds = asked > 0 ? Math.min(asked, LONGEST_WAIT) : WAITS[attempt]
            console.log(`Too many requests, waiting ${seconds} seconds.`)
            // A repair helper passes it on, the launcher says why nothing moves.
            process.send?.({ response: 'serverBusy', seconds })
            resumeAt = Math.max(resumeAt, Date.now() + seconds * 1000)
        }
    }
}

/** helios-core's download queue, with each file tried again when it is refused. */
async function downloadQueue(assets, onProgress){
    const received = Object.fromEntries(assets.map(({ id }) => [id, 0]))
    let total = 0
    let next = 0
    const fetch = asset => patiently(() => downloadFile(asset.url, asset.path, ({ transferred }) => {
        total += transferred - received[asset.id]
        received[asset.id] = transferred
        onProgress(total)
    }))
    const worker = async () => {
        while(next < assets.length) await fetch(assets[next++])
    }
    await Promise.all(Array.from({ length: AT_A_TIME }, worker))
    return received
}

/** For a repair helper process, whose helios-core receiver then downloads through the queue above. */
function intoHelios(){
    require(path.join(path.dirname(require.resolve('helios-core/dl')), 'dl', 'DownloadEngine')).downloadQueue = downloadQueue
}

module.exports = { patiently, downloadQueue, intoHelios }
