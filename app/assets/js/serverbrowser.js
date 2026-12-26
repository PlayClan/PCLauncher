/**
 * The public lists of mc-szerverek.hu, and which installed version can join a server.
 */
const { httpsRequest } = require('./modrinth')

const SITE = 'https://mc-szerverek.hu'
// shortcut: one page of 100 servers, ask for the next ones when the site lists more (72 in December 2026).
const LIST = '/servers?limit=100'
// For a whole answer, however steadily it arrives. The list was 0.7 MB in December 2026.
const TIME_LIMIT_MS = 30000
const SIZE_LIMIT = 2 * 1024 * 1024
// Only what a host name or an IPv4 address is made of, because it becomes a game argument.
const HOST = /^[a-z0-9_]([a-z0-9_.-]{0,251}[a-z0-9_])?$/i
const RELEASE = /\b\d+\.\d+(?:\.\d+)?\b/g

// The text is shown as written, less Minecraft's colour codes.
const text = (value, max) => typeof value === 'string' ? value.replace(/§./g, '').trim().slice(0, max) : ''
// The site sends some numbers as text.
const count = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0
const list = value => Array.isArray(value) ? value : []
const compare = (a, b) => a.localeCompare(b, undefined, { numeric: true })
// A picture from anywhere else would tell that host who opened the list.
const banner = value => typeof value === 'string' && value.startsWith(`${SITE}/api/`) ? value : null
const icon = value => typeof value === 'string' && value.startsWith('data:image/png;base64,') ? value : null

/** A link a server's owner typed in, or null when it is not a web address. */
function webLink(value){
    try {
        const url = new URL(value)
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
    } catch {
        return null
    }
}

function parseEvent(event){
    return {
        title: text(event?.title, 120),
        description: text(event?.description, 400),
        start: text(event?.start_time, 19),
        end: text(event?.end_time, 19)
    }
}

function parseServers(body){
    if(!Array.isArray(body?.data)) throw new Error('Not a server list.')
    return body.data
        .filter(s => typeof s?.host === 'string' && HOST.test(s.host) && s.supports_java !== false
            && Number.isInteger(s.port) && s.port > 0 && s.port < 65536)
        .map(s => ({
            id: count(s.id),
            name: text(s.name, 100) || s.host,
            host: s.host,
            port: s.port,
            icon: icon(s.favicon_url),
            banner: banner(s.banner_url),
            online: s.status === 1,
            players: count(s.online_players),
            maxPlayers: count(s.max_players),
            version: text(s.version, 60),
            minimum: text(s.supported_versions, 20),
            modes: list(s.modes).map(mode => text(mode, 30)).filter(Boolean).slice(0, 3),
            engine: text(s.engine, 20),
            original: s.is_original === true,
            modded: s.is_modded === true,
            crossplay: s.supports_crossplay === true,
            bedrock: s.supports_bedrock === true,
            votes: count(s.votes_count),
            reviews: count(s.review_count),
            rating: s.review_display_average === true ? Number(s.review_average) || null : null,
            uptime: text(s.uptime, 8),
            event: list(s.highlighted_events).map(parseEvent).filter(e => e.title).sort((a, b) => compare(a.start, b.start))[0] ?? null,
            // Set on a free highlight: when its two hours are over, as the site writes times.
            until: text(s.ends_at, 19)
        }))
}

/** The highlighted events a server has paid to have shown first. */
function parseFeatured(body){
    return list(body?.data)
        .map(event => ({ ...parseEvent(event), serverId: count(event?.server_id), serverName: text(event?.server_name, 100), banner: banner(event?.banner_url) }))
        .filter(event => event.title && event.serverId)
}

const newest = available => [...available].sort(compare).pop()

/**
 * Choose the installed Minecraft version to join a server with.
 *
 * The site's version is free text, such as "Paper 26.2" or "Velocity 1.7.2-26.3". The newest
 * installed version the text covers is used, else the newest one between the server's stated
 * minimum and its highest version. A text naming no version gets the newest installed one.
 *
 * @returns {string|null} Null when no installed version matches the server.
 */
function pickVersion(server, available){
    const named = server.version.match(RELEASE)?.sort(compare)
    if(!named) return newest(available)

    const high = server.version.includes('+') ? null : named[named.length - 1]
    // A highest version covers its patches: a server saying 26.1 is met by 26.1.2.
    const fits = low => newest(available.filter(version => compare(version, low) >= 0
        && (high == null || compare(version, high) <= 0 || version.startsWith(`${high}.`))))

    const minimum = server.minimum.match(RELEASE)?.[0]
    return fits(named[0]) ?? (minimum && fits(minimum)) ?? null
}

async function getJson(path, userAgent, request){
    const res = await request(`${SITE}/api/v1${path}`, {
        method: 'GET',
        headers: { 'User-Agent': userAgent, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(TIME_LIMIT_MS)
    })
    if(res.statusCode !== 200){
        res.destroy()
        throw new Error(`mc-szerverek.hu answered ${res.statusCode}.`)
    }
    const chunks = []
    let size = 0
    // Leaving the loop early ends the download.
    for await (const chunk of res){
        size += chunk.length
        if(size > SIZE_LIMIT) throw new Error('The answer from mc-szerverek.hu is too large.')
        chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/**
 * What the site's front page shows. Only a missing server list is an error; the featured
 * events and free highlights stay as in the previous page, if any, when they cannot be read.
 */
async function fetchFrontPage(userAgent, previous, request = httpsRequest){
    const [servers, featured, highlights] = await Promise.all([
        getJson(LIST, userAgent, request).then(parseServers),
        getJson('/events/featured', userAgent, request).then(parseFeatured).catch(() => previous?.featured ?? []),
        getJson('/servers/free-highlights', userAgent, request)
            .then(body => ({ servers: parseServers(body), slots: count(body.meta?.slots_max) }))
            .catch(() => ({ servers: previous?.highlights ?? [], slots: previous?.slots ?? 0 }))
    ])
    return { servers, featured, highlights: highlights.servers, slots: highlights.slots }
}

/** How many play on all the listed servers, without downloading the list. */
async function fetchTotal(userAgent, request = httpsRequest){
    const total = (await getJson('/servers/stats', userAgent, request))?.data?.total_players
    if(total == null) throw new Error('Not a player total.')
    return count(total)
}

/** What a server's own page says, for the details under its card. The description is HTML. */
async function fetchDetails(userAgent, id, request = httpsRequest){
    const body = await getJson(`/servers/${count(id)}`, userAgent, request)
    const server = body?.data ?? body
    return {
        description: typeof server?.description === 'string' ? server.description.slice(0, 20000) : '',
        website: webLink(server?.website_url),
        discord: webLink(server?.discord_url),
        record: count(server?.record_players),
        since: text(server?.created_at, 10)
    }
}

module.exports = { parseServers, parseFeatured, pickVersion, newest, fetchFrontPage, fetchTotal, fetchDetails }
