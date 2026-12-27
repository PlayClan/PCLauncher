/**
 * The server list behind the button under the seal, and Quick join.
 *
 * What the list says is untrusted and this window has Node access, so it is only ever set as text.
 */
const ServerBrowser = require('./assets/js/serverbrowser')

const loggerServers = LoggerUtil.getLogger('ServerBrowser')
const serversList = document.getElementById('serversList')
const serversSummary = document.getElementById('serversSummary')
const serversSearch = document.getElementById('serversSearch')
const joinAgainButton = document.getElementById('join_again_button')
const playerTotal = document.getElementById('player_total')
// The list is asked for again once it is this old, on opening and while the panel stays open.
const SERVERS_FRESH_MS = 60000
// With the list closed only the total on the bottom bar uses it, which may be older.
const TOTAL_FRESH_MS = 300000
let loading = null
// The site's front page starts with fifteen too.
const SERVERS_AT_FIRST = 15
let allServersShown = false
let frontPage = null
let checkedAt = 0
let totalCheckedAt = 0
let drawnLanguage
// A refresh redraws only what changed, so whatever is open, scrolled or loaded stays as it was.
const rowsById = new Map()
const drawnByName = new Map()
let topSection

const serverText = (key, placeHolders) => Lang.queryJS(`servers.${key}`, placeHolders)

async function showServers(){
    // Everything drawn holds text in the language it was drawn in.
    if(drawnLanguage !== ConfigManager.getLanguage()){
        drawnLanguage = ConfigManager.getLanguage()
        rowsById.clear()
        drawnByName.clear()
        topSection = null
    }
    serversSearch.placeholder = serversSearch.ariaLabel = serverText('search')
    // An older list is better than none.
    if(frontPage) renderServers(await installedVersions())
    else if(!serversList.children.length) serversList.replaceChildren(...skeletonRows(6))
    if(frontPage && !loading && Date.now() - checkedAt < SERVERS_FRESH_MS) return

    await loadFrontPage()
    if(frontPage) renderServers(await installedVersions())
    else keepChildren(serversList, [kept('error', null, serversError)])
}

function serversError(){
    const retry = modButton(serverText('retry'), async () => {
        serversList.replaceChildren()
        await showServers()
        // Not when the player has moved on meanwhile.
        if(document.activeElement === document.body) retry.focus()
    })
    return el('div', { className: 'serversMessage' }, el('p', { textContent: serverText('error') }), retry)
}

const totalPlayers = servers => servers.reduce((sum, server) => sum + server.players, 0)

function showTotal(players){
    playerTotal.textContent = players
    playerTotal.parentElement.title = serverText('playersSource')
}

/** Asks the site once however many are waiting, and puts the new total on the bottom bar. */
function loadFrontPage(){
    // Set before the answer, so a failing or slow site is not asked again at once.
    checkedAt = totalCheckedAt = Date.now()
    loading ??= ServerBrowser.fetchFrontPage(userAgent, frontPage)
        .then(page => {
            frontPage = page
            showTotal(totalPlayers(page.servers))
        })
        .catch(err => loggerServers.warn('Could not load the server list', err))
        .finally(() => loading = null)
    return loading
}

/** The total alone, for while the list is closed. */
function loadTotal(){
    totalCheckedAt = Date.now()
    ServerBrowser.fetchTotal(userAgent)
        .then(showTotal)
        .catch(err => loggerServers.warn('Could not load the player total', err))
}

// While the window can be seen, the open list and the bottom bar's total keep themselves current.
setInterval(() => {
    if(FEATURES.events || document.hidden) return
    if(eventsActive){
        if(Date.now() - checkedAt >= SERVERS_FRESH_MS) showServers()
    } else if(Date.now() - totalCheckedAt >= TOTAL_FRESH_MS){
        loadTotal()
    }
}, 5000)
if(!FEATURES.events) loadTotal()

async function installedVersions(){
    const distro = await DistroAPI.getDistribution()
    return {
        distro,
        versions: distro.servers.map(serv => serv.rawServer.minecraftVersion),
        selected: distro.getServerById(ConfigManager.getSelectedServer())?.rawServer.minecraftVersion
    }
}

function renderServers({ versions, selected }){
    const { servers, featured, highlights, slots } = frontPage
    const join = server => ({ server, selected, version: ServerBrowser.pickVersion(server, versions) })
    const listed = new Map(servers.map(server => [server.id, server]))

    serversSummary.textContent = serverText('summary', {
        players: totalPlayers(servers),
        servers: servers.length
    })

    const term = searchable(serversSearch.value.trim())
    if(term){
        const found = servers.filter(server => searchable([server.name, server.host, server.version, ...server.modes].join(' ')).includes(term))
        keepChildren(serversList, [found.length
            ? topServers(found, join, true)
            : el('p', { className: 'serversMessage', textContent: serverText('noResults') })])
        return
    }

    // An event or a highlight can only be joined through its server's entry in the list.
    const events = featured.filter(event => listed.has(event.serverId))
        .map(event => ({ event, joining: join(listed.get(event.serverId)) }))
    const picks = highlights.map(highlight => ({ highlight, joining: join(listed.get(highlight.id) ?? highlight) }))
    keepChildren(serversList, [
        events.length && kept('events', events.map(({ event, joining }) => [event, joinKey(joining)]), () =>
            serverSection(serverText('featured'), 'serverEvents', events.map(({ event, joining }) => eventCard(event, joining)))),
        picks.length && highlightsSection(picks, slots),
        servers.length
            ? topServers(servers, join)
            : el('p', { className: 'serversMessage', textContent: serverText('empty') })
    ].filter(Boolean))
}

// Without accents and case, so "tulelo" finds "Túlélő".
const searchable = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

serversSearch.oninput = async () => {
    if(frontPage) renderServers(await installedVersions())
}
clearOnEscape(serversSearch)

/** Makes these the element's children, without touching the ones already in place. */
function keepChildren(parent, children){
    children.forEach((child, index) => {
        const there = parent.children[index] ?? null
        if(there === child) return
        // Moving, unlike inserting again, keeps the focus and how far a box is scrolled.
        if(child.parentNode === parent) parent.moveBefore(child, there)
        else parent.insertBefore(child, there)
    })
    while(parent.children.length > children.length) parent.lastElementChild.remove()
}

/** Calls `draw` only when what it draws from differs from the last time. */
function redrawer(){
    const drawn = {}
    return (part, from, draw) => {
        const key = JSON.stringify(from)
        if(drawn[part] === key) return
        drawn[part] = key
        draw()
    }
}

/** Everything a join button and its dialog are made from. */
const joinKey = ({ server, version, selected }) => [server.host, server.port, server.name, server.version, version, selected]

/** The element last drawn under this name, drawn again only when what it is made from differs. */
function kept(name, from, draw){
    const key = JSON.stringify(from)
    if(drawnByName.get(name)?.key !== key) drawnByName.set(name, { key, element: draw() })
    return drawnByName.get(name).element
}

function highlightsSection(picks, slots){
    const section = kept('highlights', null, () => serverSection('', 'serverHighlights', []))
    section.firstElementChild.textContent = `${serverText('highlights')} ${picks.length}/${slots}`
    keepChildren(section.lastElementChild, picks.map(({ highlight, joining }) => highlightCard(highlight, joining)))
    return section
}

/** Favorites, then the best ranked servers, and the rest when asked for or searched for. */
function topServers(servers, join, searching = false){
    if(!topSection){
        const element = serverSection(serverText('all'), 'serverRows', [])
        const more = modButton('', async () => {
            allServersShown = true
            renderServers(await installedVersions())
        })
        more.classList.add('serversMore')
        topSection = { element, rows: element.lastElementChild, more }
    }
    const { element, rows, more } = topSection
    element.firstElementChild.textContent = searching ? serverText('found', { count: servers.length }) : serverText('all')
    const favorites = new Set(ConfigManager.getFavoriteServers())
    const starred = servers.filter(server => favorites.has(server.id))
    const ordered = [...starred, ...servers.filter(server => !favorites.has(server.id))]
    const shown = allServersShown || searching ? ordered : ordered.slice(0, Math.max(SERVERS_AT_FIRST, starred.length))
    keepChildren(rows, shown.map(server => {
        if(!rowsById.has(server.id)) rowsById.set(server.id, serverRow())
        const row = rowsById.get(server.id)
        // The site's own place, wherever the row stands here.
        row.update(join(server), frontPage.servers.indexOf(server) + 1)
        return row.element
    }))
    if(shown.length < servers.length){
        more.textContent = serverText('showAll', { count: servers.length })
        keepChildren(element, [...[...element.children].filter(child => child !== more), more])
    } else {
        more.remove()
    }
    return element
}

function serverSection(title, className, cards){
    return el('section', {},
        el('h3', { className: 'serversHeading', textContent: title }),
        el('div', { className }, ...cards))
}

/** A banner from the site, which takes no room if it cannot be loaded. */
function serverBanner(url){
    if(!url) return null
    const img = el('img', { className: 'serverBanner', src: url, alt: '', loading: 'lazy', draggable: false })
    img.onerror = () => img.remove()
    return img
}

const serverAddress = server => server.port === 25565 ? server.host : `${server.host}:${server.port}`

/** The join button. The version is only named when it is not the selected one. */
function joinColumn({ server, version, selected }){
    const note = !version ? serverText('noMatch') : version !== selected && serverText('with', { version })
    return el('div', { className: 'serverJoin' }, ...[
        modButton(serverText('join'), e => quickJoin(server, version, e.currentTarget)),
        note && el('span', { className: 'modSub', textContent: note })
    ].filter(Boolean))
}

/** "Dec 19 – Jan 17" from the site's "2026-12-19 11:00:00". */
function eventDates({ start, end }){
    const locale = ConfigManager.getLanguage().replace('_', '-')
    const day = value => {
        const date = new Date(value.replace(' ', 'T'))
        return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
    }
    const from = day(start), to = day(end)
    return to && to !== from ? `${from} – ${to}` : from
}

function eventCard(event, joining){
    return el('article', { className: 'serverEvent', title: event.description },
        serverBanner(event.banner),
        el('div', { className: 'serverEventBody' },
            el('div', { className: 'modMain' },
                el('span', { className: 'serverName', textContent: event.title }),
                el('span', { className: 'modSub', textContent: `${event.serverName} · ${eventDates(event)}` })),
            joinColumn(joining)))
}

function highlightCard(server, joining){
    const part = (name, from, draw) => kept(`${name} ${server.id}`, from, draw)
    const card = part('highlight', null, () => el('article', { className: 'serverHighlight' }))
    keepChildren(card, [
        part('highlightIcon', [server.icon, server.name], () => modIcon(server.icon, server.name)),
        part('highlightText', [server.name, server.players, server.maxPlayers, server.until], () => el('div', { className: 'modMain' },
            el('span', { className: 'modName', textContent: server.name, title: server.name }),
            el('span', { className: 'modSub', textContent: `${serverText('players', { players: server.players, max: server.maxPlayers })} · ${serverText('until', { time: server.until.slice(11, 16) })}` }))),
        part('highlightJoin', joinKey(joining), () => joinColumn(joining))
    ])
    return card
}

/** One line per server. Everything else opens under it. */
function serverRow(){
    let server
    const redraw = redrawer()
    const rank = el('span', { className: 'serverRank' })
    let icon = el('span')
    const title = el('div', { className: 'serverTitle' })
    const meta = el('span')
    const ad = el('div', { className: 'serverAd' })
    let join = el('div')
    const chevron = el('button', { className: 'serverChevron', ariaLabel: serverText('details'), title: serverText('details') })
    chevron.setAttribute('aria-expanded', 'false')
    const star = el('button', { className: 'serverStar', onclick: () => toggleFavorite(server.id) })
    const head = el('div', { className: 'serverRowTop' },
        rank, icon, el('div', { className: 'modMain' }, title, meta), ad, join, star, chevron)

    const summary = el('div')
    const details = el('div', { className: 'serverDetails', hidden: true }, summary, el('div'))
    const element = el('article', { className: 'serverRow' }, head, details)
    // Player counts are not in the summary, so they alone do not redraw it.
    const drawSummary = () => redraw('summary', { ...server, players: 0, maxPlayers: 0 },
        () => summary.replaceChildren(...serverSummary(server)))

    // The whole line opens the server, except where it has its own button.
    head.onclick = e => {
        if(e.target !== chevron && e.target.closest('button')) return
        drawSummary()
        toggleDetails(server, element, details, chevron)
    }

    const update = (joining, place) => {
        server = joining.server
        rank.textContent = place
        redraw('icon', [server.icon, server.name], () => {
            const next = modIcon(server.icon, server.name)
            icon.replaceWith(next)
            icon = next
        })
        redraw('title', [server.name, server.event], () => title.replaceChildren(...[
            el('span', { className: 'serverName', textContent: server.name, title: server.name }),
            server.event && el('span', { className: 'serverBadge', textContent: serverText('eventBadge'), title: server.event.title })
        ].filter(Boolean)))
        const players = server.online
            ? serverText('players', { players: server.players, max: server.maxPlayers })
            : serverText('offline')
        meta.className = `serverMeta${server.online ? '' : ' serverDown'}`
        meta.textContent = [players, server.modes.slice(0, 2).join(', '), server.rating && `\u2605 ${server.rating.toFixed(1)}`].filter(Boolean).join('  \u00b7  ')
        redraw('ad', server.banner, () => ad.replaceChildren(...[serverBanner(server.banner)].filter(Boolean)))
        redraw('join', joinKey(joining), () => {
            const next = joinColumn(joining)
            join.replaceWith(next)
            join = next
        })
        element.toggleAttribute('offline', !server.online)
        const favorite = ConfigManager.getFavoriteServers().includes(server.id)
        star.textContent = favorite ? '\u2605' : '\u2606'
        star.setAttribute('aria-pressed', String(favorite))
        star.ariaLabel = serverText('favorite')
        star.title = serverText(favorite ? 'unfavorite' : 'favorite')
        if(!details.hidden) drawSummary()
    }
    return { element, update }
}

async function toggleFavorite(id){
    const favorites = ConfigManager.getFavoriteServers()
    ConfigManager.setFavoriteServers(favorites.includes(id) ? favorites.filter(other => other !== id) : [...favorites, id])
    ConfigManager.save()
    renderServers(await installedVersions())
}

/** The button beside Start that goes back to the last joined server. */
function drawJoinAgain(){
    const last = ConfigManager.getLastServer()
    joinAgainButton.hidden = !last
    if(last) joinAgainButton.title = serverText('joinAgainTitle', { server: last.name })
}
window.drawJoinAgain = drawJoinAgain
drawJoinAgain()

joinAgainButton.onclick = async () => {
    const last = ConfigManager.getLastServer()
    // The list's entry is newer, the server may have moved since.
    const server = frontPage?.servers.find(other => other.id === last.id) ?? last
    const { versions } = await installedVersions()
    await quickJoin(server, ServerBrowser.pickVersion(server, versions), joinAgainButton)
}

/** What the list already says about a server, shown when its line is opened. */
function serverSummary(server){
    const facts = [
        `♥ ${server.votes} ${serverText('votes')}`,
        server.rating && `★ ${server.rating.toFixed(1)} (${server.reviews} ${serverText('reviews')})`,
        server.uptime && serverText('uptime', { uptime: server.uptime })
    ].filter(Boolean)
    const tags = [
        server.version,
        server.engine && !server.version.toLowerCase().includes(server.engine.toLowerCase()) && server.engine,
        ...server.modes,
        server.original && serverText('original'),
        server.modded && serverText('modded'),
        server.crossplay && 'Crossplay',
        server.bedrock && 'Bedrock'
    ].filter(Boolean)
    return [
        serverBanner(server.banner),
        el('div', { className: 'serverFacts' },
            el('span', { className: 'serverAddress', textContent: serverAddress(server) }),
            ...facts.map(textContent => el('span', { textContent }))),
        el('div', { className: 'serverTags' }, ...tags.map(textContent => el('span', { textContent }))),
        server.event && el('div', { className: 'serverCardEvent' },
            el('strong', { textContent: server.event.title }),
            el('span', { textContent: eventDates(server.event) }),
            el('p', { textContent: server.event.description }))
    ].filter(Boolean)
}

/** The description as plain text. A parsed document runs no script and loads no picture. */
function plainText(html){
    const marked = html.replace(/<br\s*\/?>|<\/(p|li|h\d|div)>/gi, '$&\n')
    const { body } = new DOMParser().parseFromString(marked, 'text/html')
    body.querySelectorAll('script, style').forEach(node => node.remove())
    return body.textContent.replace(/\n\s*\n\s*/g, '\n\n').trim()
}

async function toggleDetails(server, row, box, button){
    box.hidden = !box.hidden
    button.setAttribute('aria-expanded', String(!box.hidden))
    row.classList.toggle('open', !box.hidden)
    if(box.hidden || box.dataset.loaded) return
    // Set while it loads too, so opening it again does not ask twice.
    box.dataset.loaded = 'true'
    const page = box.lastElementChild
    page.replaceChildren(el('span', { className: 'modLine modLoading' }))
    try {
        const info = await ServerBrowser.fetchDetails(userAgent, server.id)
        const link = (href, label) => href && el('a', { href, textContent: label })
        page.replaceChildren(...[
            el('p', { className: 'serverDescription', textContent: plainText(info.description) || serverText('noDescription') }),
            el('div', { className: 'serverFacts' }, ...[
                info.record > 0 && el('span', { textContent: serverText('record', { count: info.record }) }),
                info.since && el('span', { textContent: serverText('since', { date: info.since }) }),
                link(info.website, serverText('website')),
                link(info.discord, 'Discord')
            ].filter(Boolean))
        ])
    } catch(err) {
        loggerServers.warn('Could not load the server details', err)
        // Opening it again asks again.
        delete box.dataset.loaded
        page.replaceChildren(el('p', { textContent: serverText('detailsError') }))
    }
}

/** Whether a launch is being prepared, when a second one must not start. */
function launchBusy(){
    return launch_details.style.display === 'flex'
        || (document.getElementById('launch_button').disabled && ConfigManager.getSelectedServer() != null)
}

/** The newest release this computer can play that the server says it takes, or null. */
async function releaseFor(server){
    const manifest = await new MojangIndexProcessor(ConfigManager.getCommonDirectory(), '').loadVersionManifest().catch(() => null)
    return manifest ? ServerBrowser.pickVersion(server, CustomVersions.playableReleases(manifest)) : null
}

/**
 * Says which server and which Minecraft version before anything starts.
 * The button that was pressed shimmers while Mojang is asked for its releases.
 */
async function quickJoin(server, version, button){
    if(launchBusy() || button.classList.contains('modLoading')) return
    const { distro, versions, selected } = await installedVersions()
    // With no version that matches the server, the newest is offered and the player decides.
    const wanted = version ?? ServerBrowser.newest(versions)
    // With none that matches, a version of the server's release can be made instead.
    let release = null
    if(!version){
        button.classList.add('modLoading')
        release = await releaseFor(server).finally(() => button.classList.remove('modLoading'))
    }
    // Looking the release up takes a moment, and another dialog may have opened in it.
    if(launchBusy() || isOverlayVisible()) return
    if(!wanted && !release){
        setOverlayContent(serverText('mismatchTitle'), serverText('noVersions'), Lang.queryJS('settings.ok'))
        setOverlayExtras({ tone: 'warning' })
        setOverlayHandler(null)
        toggleOverlay(true)
        return
    }

    const installed = () => (wanted === selected
        ? distro.getServerById(ConfigManager.getSelectedServer())
        : distro.servers.find(serv => serv.rawServer.minecraftVersion === wanted)) ?? distro.getMainServer()

    const join = serv => {
        if(serv.rawServer.id !== ConfigManager.getSelectedServer()) updateSelectedServer(serv)
        // Back to the landing screen, where the launch shows its progress.
        if(eventsActive) document.getElementById('eventsButton').click()
        const { id, name, host, port, version, minimum } = server
        ConfigManager.setLastServer({ id, name, host, port, version, minimum })
        ConfigManager.save()
        drawJoinAgain()
        requestLaunch({ hostname: server.host, port: server.port })
    }

    const createAndJoin = async () => {
        setOverlayContent(serverText('mismatchTitle'), serverText('creating', { version: release }), Lang.queryJS('settings.ok'))
        setOverlayExtras({ busy: true })
        toggleOverlay(true)
        try {
            // Closes the dialog and selects what it made.
            await createVersion(release, '', { type: 'vanilla' })
        } catch(err) {
            loggerServers.warn('Could not make a version for the server', err)
            setOverlayContent(serverText('mismatchTitle'), overlayText('createFailed'), Lang.queryJS('settings.ok'))
            setOverlayExtras({ tone: 'error' })
            setOverlayHandler(() => toggleOverlay(false))
            toggleOverlay(true)
            return
        }
        join(distro.getServerById(ConfigManager.getSelectedServer()))
    }

    setOverlayContent(
        serverText(version ? 'confirmTitle' : 'mismatchTitle'),
        serverText(version ? 'confirm' : release ? 'mismatchCreate' : 'mismatch'),
        serverText(version ? 'confirmJoin' : release ? 'continue' : 'joinAnyway'),
        serverText('cancel'))
    setOverlayExtras({
        tone: version ? 'info' : 'warning',
        items: [
            [serverText('server'), server.name],
            !version && [serverText('serverVersion'), server.version],
            !release && [serverText('gameVersion'), wanted]
        ].filter(Boolean),
        ...(release && {
            choices: [
                { value: 'create', label: serverText('createOption', { version: release }), detail: serverText('createDetail') },
                wanted && { value: 'join', label: serverText('joinWith', { version: wanted }), detail: serverText('joinWithDetail') }
            ].filter(Boolean),
            chosen: 'create'
        })
    })
    setOverlayHandler(() => {
        const create = release && overlayChoice() === 'create'
        toggleOverlay(false, false)
        if(create) createAndJoin()
        else join(installed())
    })
    setDismissHandler(() => {
        toggleOverlay(false, false)
    })
    toggleOverlay(true, true)
}
