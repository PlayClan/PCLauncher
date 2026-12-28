// Puts a game log on mclo.gs, where anyone with the link can read it. The site hides some personal
// details by itself but does not promise to, so they are taken out before anything is sent.
const net = require('net')

const { httpsRequest } = require('./modrinth')

const UPLOAD = 'https://api.mclo.gs/1/log'
const LINK = /^https:\/\/mclo\.gs\/\w+$/
// The site cuts longer logs at the end, where the crash is.
const MAX_LINES = 25000
const HIDDEN = '********'

const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Each keeps what its groups caught and hides the rest.
const PRIVATE = [
    // What players write to each other, and their names.
    /(\[CHAT\] ?).*/g,
    // The same from a world opened to friends, where the game is the server too.
    /(\[Not Secure\] ).*/g,
    /(\]: )<[^>\r\n]{1,64}> .*/g,
    /( issued server command: ).*/g,
    /( logged in with entity id \d+ at ).*/g,
    /(Setting user: ).*/g,
    /(Session ID is ).*/g,
    /(Connecting to ).+, \d+/g,
    // As a list, the way mod loaders print the start options, and as a command line.
    /(--(?:username|uuid|accessToken|clientId|xuid|server|quickPlay\w+), *)[^,\]\r\n]+/gi,
    /(--(?:username|uuid|accessToken|clientId|xuid|server|quickPlay\w+)[ =]+)[^\s,]+/gi,
    /((?:user\.name|USERNAME) ?[=:] ?)[^\s,]+/gi,
    // Sign-in tokens.
    /()\beyJ[\w-]+\.[\w-]+\.[\w-]*/g,
    // E-mail addresses. A mod with its version, like fabric-api@0.1, is not one.
    /()[\w.+-]{1,64}@[a-z][\w-]*(?:\.[\w-]+)*\.[a-z]{2,}\b/gi,
    // Player ids.
    /()\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/gi,
    // The folder of another user of the computer.
    /([\\/](?:Users|home)[\\/]+)[^\\/\r\n]+(?=[\\/])/g
]

// Where a server names a player. Such a name is hidden wherever else it stands.
const PLAYERS = /UUID of player ([\w.]{3,17}) is |\]: ([\w.]{3,17})(?: (?:joined|left) the game| lost connection:| issued server command:|\[(?:\/|local).{1,80}?\] logged in)/g

/** Finds a folder however it is written: with either slash, doubled ones, or as part of an address. */
function folderPattern(folder){
    const names = folder.split(/[\\/]+/).filter(Boolean)
    const written = names.map(name => `(?:${escape(name)}|${escape(encodeURIComponent(name))})`).join('[\\\\/]+')
    return new RegExp(`${/^[\\/]/.test(folder) ? '[\\\\/]+' : ''}${written}(?![\\w-])`, 'gi')
}

/**
 * The log as it may be shown to anyone.
 *
 * @param {string} text
 * @param {Object} known What is known about this player.
 * @param {string[]} known.words Names and ids to hide.
 * @param {Object<string, string>} known.folders Folders, by what is written in their place.
 */
exports.clean = function(text, { words = [], folders = {} } = {}){
    const players = [...text.matchAll(PLAYERS)].map(([, one, other]) => one ?? other)
    let clean = text.split('\n').slice(-MAX_LINES).join('\n')
    // The longest first, one can lie in another.
    for(const [label, folder] of Object.entries(folders).sort(([, a], [, b]) => b.length - a.length)){
        clean = clean.replace(folderPattern(folder), () => label)
    }
    for(const pattern of PRIVATE) clean = clean.replace(pattern, (_, kept) => kept + HIDDEN)
    // A version number can look like an address.
    clean = clean.replace(/(?<![\w.-])(?<!(?:version|forge):?[ @:])\d{1,3}(?:\.\d{1,3}){3}(?![\w-]|\.\d)/gi, found => net.isIPv4(found) && !/^(127|0)\./.test(found) ? HIDDEN : found)
    clean = clean.replace(/(?<![\w:.])(?=[\da-f]{0,4}:)[\da-f:.]{2,45}(?![\w:])/gi, found => net.isIPv6(found) && !/^[0:]+1?$/.test(found) ? HIDDEN : found)
    for(const word of [...new Set([...words, ...players])].filter(word => word?.length > 2).sort((a, b) => b.length - a.length)){
        clean = clean.replace(new RegExp(`(?<!\\w)${escape(word)}(?!\\w)`, 'gi'), HIDDEN)
    }
    return clean
}

/**
 * @param {string} content A log that clean returned.
 * @returns {Promise<string>} The link to it.
 */
exports.upload = async function(content, { userAgent, request = httpsRequest }){
    const res = await request(new URL(UPLOAD), {
        method: 'POST',
        headers: { 'User-Agent': userAgent, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, source: 'PlayClan Launcher' })
    })
    const body = Buffer.concat(await res.toArray()).toString('utf8')
    if(res.statusCode !== 200) throw new Error(`mclo.gs answered ${res.statusCode}.`)
    const { success, url, error } = JSON.parse(body)
    if(!success) throw new Error(`mclo.gs refused the log: ${error}`)
    // It is copied and opened, so it has to be what it says.
    if(!LINK.test(url)) throw new Error('mclo.gs sent a link that was not expected.')
    return url
}
