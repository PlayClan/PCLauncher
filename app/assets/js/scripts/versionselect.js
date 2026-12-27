/**
 * The player's own versions in the version select of overlay.ejs.
 * Names are set with textContent here, never as HTML.
 */

const ModPack = require('./assets/js/mrpack')
const PackInstall = require('./assets/js/packinstall')

// The tab that is open, and that the form goes back to.
let versionPane = 'official'
// The version being renamed, or null while the form makes a new one.
let renamedVersion = null
// The modpack the form is about, null for any other version. file and pack, which is what was read from it,
// are missing while a pack from Modrinth is on its way. versions are the ones Modrinth has.
let openedPack = null
// Stops the install that is running, or null.
let packInstall = null
// Stops the download of the last pack file asked for.
let packFetch = null
// Pack files are fetched and removed one after another, they share one place.
let packFiles = Promise.resolve()
// Counts the loader lookups, so a late answer for an earlier choice is dropped.
let loaderLookup = 0

const versionElement = id => document.getElementById(id)
const overlayText = (key, names) => Lang.queryJS(`overlay.${key}`, names)

const OFFICIAL_SOURCE = ':official'
const forgePage = minecraft => `https://files.minecraftforge.net/net/minecraftforge/forge/index_${encodeURIComponent(minecraft)}.html`

/** What to say about a Forge installer that will not do, or null for any other error. */
function installerError(err){
    return ['notInstaller', 'wrongMinecraft', 'mismatch', 'wrongForge'].includes(err.code) ? overlayText(err.code, err.details) : null
}

/** Shows the official list, the player's own versions, the modpacks or the form, which belongs to the tab it was opened from. */
function showVersionPane(pane){
    if(pane !== 'form') leavePack()
    versionElement('serverSelectList').hidden = pane !== 'official'
    versionElement('customSelectList').hidden = pane !== 'custom'
    versionElement('modpackBrowsePane').hidden = pane !== 'packs'
    versionElement('customForm').hidden = pane !== 'form'
    if(pane === 'form') return
    versionPane = pane
    versionElement('versionTabOfficial').setAttribute('aria-selected', String(pane === 'official'))
    versionElement('versionTabCustom').setAttribute('aria-selected', String(pane === 'custom'))
    versionElement('versionTabPacks').setAttribute('aria-selected', String(pane === 'packs'))
    if(pane === 'packs') browseModpacks()
}

function populateCustomListings(distro){
    const selected = ConfigManager.getSelectedServer()
    const rowOf = serv => {
        const { id, name, icon, description, minecraftVersion } = serv.rawServer
        const element = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text })

        const listing = element('button', 'serverListing')
        listing.setAttribute('servid', id)
        listing.toggleAttribute('selected', id === selected)
        const image = Object.assign(element('img', 'serverListingImg'), { src: icon, alt: '' })
        const info = element('div', 'serverListingInfo')
        info.append(element('div', 'serverListingVersion', minecraftVersion))
        const details = element('div', 'serverListingDetails')
        details.append(element('span', 'serverListingName', name), element('span', 'serverListingDescription', description), info)
        listing.append(image, details)

        const action = (symbol, label, run) => {
            const button = element('button', 'customAction', symbol)
            button.title = label
            button.setAttribute('aria-label', `${label}: ${name}`)
            button.onclick = run
            return button
        }
        const row = element('div', 'customRow')
        row.append(listing,
            action('✎', overlayText('rename'), () => openCustomForm(serv)),
            action('✕', overlayText('remove'), () => confirmDeleteVersion(serv)))
        return row
    }
    const own = distro.servers.filter(serv => serv.rawServer.custom)
    const packs = own.filter(serv => serv.rawServer.modpack)
    versionElement('modpackInstalledList').replaceChildren(...packs.map(rowOf))
    versionElement('modpackInstalled').hidden = packs.length === 0
    const rows = own.filter(serv => !serv.rawServer.modpack).map(rowOf)
    if(rows.length === 0){
        rows.push(Object.assign(document.createElement('p'), { className: 'customEmpty', textContent: overlayText('emptyCustom') }))
    }
    versionElement('customSelectListScrollable').replaceChildren(...rows)
}

/**
 * @param {Object} [serv] The version to rename. Without it the form makes a new one.
 * @param {{file: string, pack: Object}} [opened] The modpack to install instead.
 */
async function openCustomForm(serv, opened = null){
    leavePack()
    renamedVersion = serv?.rawServer.id ?? null
    openedPack = opened
    // An answer for the form as it was is of no use now.
    loaderLookup++
    const select = versionElement('customMinecraft')
    const name = versionElement('customName')
    const submit = versionElement('customSubmit')
    const status = versionElement('customStatus')
    for(const id of ['customMinecraftField', 'customLoaderField']){
        versionElement(id).hidden = renamedVersion != null || openedPack != null
    }
    versionElement('customLoaderVersionField').hidden = true
    versionElement('customInstallerField').hidden = true
    versionElement('customInstaller').value = ''
    versionElement('customCopyField').hidden = true
    versionElement('customCopyFrom').replaceChildren()
    versionElement('customPack').hidden = true
    versionElement('customPackVersionField').hidden = true
    versionElement('customProgress').hidden = true
    versionElement('customBack').textContent = overlayText('back')
    name.value = serv?.rawServer.name ?? ''
    name.placeholder = serv?.rawServer.minecraftVersion ?? ''
    submit.textContent = overlayText(renamedVersion ? 'save' : openedPack ? 'install' : 'create')
    submit.disabled = false
    status.textContent = ''
    if(openedPack?.pack) showPack(openedPack.pack)
    showVersionPane('form')
    if(openedPack) return
    if(renamedVersion){
        name.focus()
        return
    }

    submit.disabled = true
    status.textContent = overlayText('loadingVersions')
    const manifest = await new MojangIndexProcessor(ConfigManager.getCommonDirectory(), '').loadVersionManifest()
    // The form may have been left, or opened to rename, while Mojang answered.
    if(versionElement('customForm').hidden || renamedVersion || openedPack) return
    if(!manifest){
        status.textContent = overlayText('versionsFailed')
        return
    }
    select.replaceChildren(...CustomVersions.playableReleases(manifest).map(id => new Option(id, id)))
    versionElement('customLoader').replaceChildren(...Object.entries(CustomVersions.LOADERS).map(([type, label]) => new Option(label, type)))
    await showCopySources()
    await showLoaderChoices()
    select.focus()
}

/* Modpacks. What a pack says is only ever set as text. */

const PACK_FAULTS = ['notPack', 'unsafePath', 'badSource', 'unsupported']

/** Old Forge builds are written with and without the Minecraft version at the end. */
const forgeBuilds = ({ minecraft, loader }) => [loader.version, `${loader.version}-${minecraft}`]

const keptForgeBuild = pack => forgeBuilds(pack).find(version => loaderClient('forge').hasInstaller({
    commonDir: ConfigManager.getCommonDirectory(), gameVersion: pack.minecraft, version
}))

async function playableReleases(){
    const manifest = await new MojangIndexProcessor(ConfigManager.getCommonDirectory(), '').loadVersionManifest()
    return manifest && CustomVersions.playableReleases(manifest)
}

async function readPack(file){
    const pack = await ModPack.read(file)
    const releases = await playableReleases()
    if(releases && !releases.includes(pack.minecraft)){
        throw Object.assign(new Error('unsupported'), { code: 'unsupported', detail: `Minecraft ${pack.minecraft}` })
    }
    return pack
}

async function openPack(file){
    let pack
    try {
        pack = await readPack(file)
    } catch(err) {
        console.error('Could not read the modpack', err)
        setOverlayContent(overlayText('packFailedTitle'), overlayText(PACK_FAULTS.includes(err.code) ? err.code : 'notPack'), overlayText('deleteBack'))
        setOverlayExtras({ tone: 'error', detail: String(err.detail ?? '').slice(0, 200) })
        setOverlayHandler(async () => {
            await toggleServerSelection(true)
            showVersionPane('packs')
        })
        toggleOverlay(true)
        return
    }
    await openCustomForm(null, { file, pack })
}

/** The form lets go of its pack. A download stops, and the file goes once nothing uses it. */
function leavePack(){
    if(packInstall || !openedPack) return
    openedPack = null
    packFetch?.abort()
    packFiles = packFiles.then(() => fs.promises.rm(PackInstall.packFile(ConfigManager.getInstanceDirectory()), { force: true }))
        .catch(err => console.error('Could not remove a pack file', err))
}

/** Opens the form for a modpack on Modrinth, with its best version picked. */
async function openProject(hit){
    await openCustomForm(null, {})
    const opened = openedPack
    const status = versionElement('customStatus')
    const select = versionElement('customPackVersion')
    versionElement('customSubmit').disabled = true
    status.textContent = overlayText('loadingVersions')
    try {
        const listed = await modrinth.projectVersions(hit.project_id, undefined, versionElement('modpackMinecraft').value)
        if(openedPack !== opened) return
        opened.versions = listed.filter(version => version.environment !== 'dedicated_server_only' && version.files.length)
    } catch(err) {
        if(openedPack !== opened) return
        console.error('Could not list the versions of a modpack', err)
        status.textContent = errorText(err)
        return
    }
    if(opened.versions.length === 0){
        status.textContent = overlayText('packNoVersion')
        return
    }
    select.replaceChildren(...opened.versions.map(({ id, version_number: number, game_versions: games, version_type: type }) =>
        new Option([number, `Minecraft ${games.join(', ')}`, type !== 'release' && modText(`type_${type}`)].filter(Boolean).join(' \u00b7 '), id)))
    select.value = Modrinth.preferredVersion(opened.versions).id
    versionElement('customPackVersionField').hidden = false
    await loadPackVersion()
}

/** Fetches the picked version of the pack and shows what is in it. */
async function loadPackVersion(){
    const opened = openedPack
    const version = opened.versions.find(({ id }) => id === versionElement('customPackVersion').value)
    const { filename, url, size, hashes } = Modrinth.primaryFile(version)
    const bar = versionElement('customProgress')
    const status = versionElement('customStatus')
    const file = PackInstall.packFile(ConfigManager.getInstanceDirectory())
    packFetch?.abort()
    const fetch = packFetch = new AbortController()
    let got = 0
    const progress = bytes => {
        got += bytes
        if(packFetch !== fetch || fetch.signal.aborted) return
        bar.value = Math.min(100, got / size * 100)
        status.textContent = overlayText('packFetching', { received: fileSize(got), size: fileSize(size) })
    }
    opened.pack = null
    versionElement('customPack').hidden = true
    versionElement('customInstallerField').hidden = true
    versionElement('customSubmit').disabled = true
    bar.hidden = false
    progress(0)
    let failure
    try {
        const reading = packFiles.then(async () => {
            fetch.signal.throwIfAborted()
            await PackInstall.download({ path: filename, urls: [url], sha512: hashes.sha512 }, file, { userAgent, signal: fetch.signal, received: progress })
            return readPack(file)
        })
        packFiles = reading.catch(() => {})
        opened.pack = await reading
        opened.file = file
    } catch(err) {
        failure = err
    }
    // Left, or another version was picked meanwhile.
    if(openedPack !== opened || packFetch !== fetch) return
    bar.hidden = true
    status.textContent = failure ? packError(failure) : ''
    if(failure){
        console.error('Could not get the modpack', failure)
        return
    }
    versionElement('customSubmit').disabled = false
    showPack(opened.pack)
}

function showPack(pack){
    const { type, version } = pack.loader
    const total = list => list.reduce((sum, { size }) => sum + size, 0)
    const mods = [...pack.files, ...pack.overrides].filter(({ path: name }) => /^mods\/.+\.jar$/i.test(name))
    const optional = mods.filter(mod => mod.optional).length
    versionElement('customPackItems').replaceChildren(...[
        [overlayText('packRow'), pack.name.includes(pack.version) ? pack.name : `${pack.name} ${pack.version}`],
        ['Minecraft', pack.minecraft],
        [overlayText('packLoader'), [CustomVersions.LOADERS[type], version].filter(Boolean).join(' ')],
        [overlayText('packMods'), mods.length],
        ...(optional ? [[overlayText('packOptional'), optional]] : []),
        [overlayText('packSize'), fileSize(total(pack.files))]
    ].flatMap(([label, value]) => [el('dt', { textContent: label }), el('dd', { textContent: value })]))
    versionElement('customPack').hidden = false
    const unchecked = ModPack.unchecked(pack)
    versionElement('customPackNotice').textContent = overlayText('packNotice', { count: unchecked })
    versionElement('customPackNotice').hidden = unchecked === 0

    // A name the player typed stays when another version of the pack is picked.
    versionElement('customName').value ||= pack.name
    versionElement('customName').placeholder = CustomVersions.defaultName(pack.minecraft, type)
    if(type === 'forge' && !keptForgeBuild(pack)){
        versionElement('customInstallerField').hidden = false
        versionElement('customForgeLink').href = forgePage(pack.minecraft)
        showInstallerName()
        versionElement('customSubmit').disabled = true
    }
}

/** The loader a pack was made with. Forge needs the installer of that very build. */
async function packLoader(pack){
    if(pack.loader.type !== 'forge') return pack.loader
    const kept = keptForgeBuild(pack)
    if(kept) return { type: 'forge', version: kept }
    const version = await importForge(pack.minecraft)
    if(forgeBuilds(pack).includes(version)) return { type: 'forge', version }
    throw Object.assign(new Error('wrongForge'), { code: 'wrongForge', details: { found: version, wanted: pack.loader.version } })
}

async function installPack({ file, pack }, name){
    const bar = versionElement('customProgress')
    const status = versionElement('customStatus')
    const size = pack.files.reduce((sum, entry) => sum + entry.size, 0)
    packInstall = new AbortController()
    const lock = on => {
        for(const id of ['versionTabs', 'customFields']) versionElement(id).inert = on
        // Its own Cancel is the only one while this runs.
        versionElement('serverSelectActions').style.visibility = on ? 'hidden' : ''
        versionElement('customSubmit').hidden = on
        bar.hidden = !on
        versionElement('customBack').textContent = overlayText(on ? 'cancel' : 'back')
    }
    lock(true)
    bar.value = 0
    status.textContent = overlayText('packPreparing')
    let shown = 0
    let selected
    try {
        selected = await createVersion(pack.minecraft, name, await packLoader(pack), id => PackInstall.install({
            file, pack, id, userAgent, signal: packInstall.signal, instancesDir: ConfigManager.getInstanceDirectory(),
            onProgress: ({ done, received }) => {
                const finished = done === pack.files.length
                if(!finished && Date.now() - shown < 100) return
                shown = Date.now()
                bar.value = finished ? 100 : size ? Math.min(99, received / size * 100) : done / pack.files.length * 100
                status.textContent = finished ? overlayText('packUnpacking')
                    : overlayText('packDownloading', { done, total: pack.files.length, received: fileSize(received), size: fileSize(size) })
            }
        }))
    } finally {
        packInstall = null
        lock(false)
    }
    leavePack()
    // The version select may be opening again just now, with the form still in it.
    if(!selected) await prepareServerSelectionList()
}

function packError(err){
    if(err.name === 'AbortError') return ''
    if(err.code === 'ENOSPC') return overlayText('packSpace')
    if(err.code === 'download') return overlayText('packDownload', { file: err.detail })
    return overlayText(PACK_FAULTS.includes(err.code) ? err.code : 'packFailed')
}

/** Lists where a new version can take worlds, settings and mods from. Nothing is picked to begin with. */
async function showCopySources(){
    const distro = await DistroAPI.getDistribution()
    const candidates = [
        [OFFICIAL_SOURCE, overlayText('copyOfficial'), DropinModUtil.officialMinecraftDir()],
        ...distro.servers.map(serv => [serv.rawServer.id, serv.rawServer.name, path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id)])
    ]
    const useful = await Promise.all(candidates.map(async ([id, , dir]) => await DropinModUtil.hasSomethingToImport(dir)
        || (id !== OFFICIAL_SOURCE && enabledMods(distro.getServerById(id)).length > 0)))
    const sources = candidates.filter((_, i) => useful[i])
    versionElement('customCopyFrom').replaceChildren(new Option(overlayText('copyNothing'), ''), ...sources.map(([value, label]) => new Option(label, value)))
    versionElement('customCopyField').hidden = sources.length === 0
}

/** Shows what the chosen folder holds and copies it into the version just made, once the player agrees. */
async function copyIntoNewVersion(from){
    const distro = await DistroAPI.getDistribution()
    const target = distro.getServerById(ConfigManager.getSelectedServer())
    const official = from === OFFICIAL_SOURCE
    const source = official
        ? { id: null, dir: DropinModUtil.officialMinecraftDir() }
        : { id: from, dir: path.join(ConfigManager.getInstanceDirectory(), from) }
    const names = { source: distro.getServerById(source.id)?.rawServer.name, target: target.rawServer.name }
    await askToBring(distro, source, target, {
        title: Lang.queryJS('landing.bringOverTitle'),
        content: Lang.queryJS(official ? 'landing.bringOverOfficialContent' : 'landing.copyIntoContent', names),
        yes: Lang.queryJS('landing.bringOverYes'),
        no: Lang.queryJS('landing.bringOverNo'),
        failed: Lang.queryJS('landing.copyIntoFailed')
    })
}

/** Offers the loaders that have a build for the chosen release, with the newest stable one picked. */
async function showLoaderChoices(){
    const minecraft = versionElement('customMinecraft').value
    const loader = versionElement('customLoader')
    const version = versionElement('customLoaderVersion')
    const status = versionElement('customStatus')
    const submit = versionElement('customSubmit')
    const lookup = ++loaderLookup
    submit.disabled = true
    status.textContent = overlayText('loadingVersions')

    const builds = {}
    let failed = false
    await Promise.all([...loader.options].filter(o => o.value !== 'vanilla').map(async option => {
        builds[option.value] = await loaderClient(option.value).versions(minecraft).catch(err => {
            console.warn('Could not list loader versions', err)
            failed = true
            return []
        })
    }))
    if(lookup !== loaderLookup) return

    for(const option of loader.options){
        option.disabled = option.value !== 'vanilla' && builds[option.value].length === 0
    }
    if(loader.selectedOptions[0].disabled){
        loader.value = 'vanilla'
    }
    const list = builds[loader.value] ?? []
    version.replaceChildren(...list.map(entry => new Option(entry.version, entry.version)))
    version.value = (list.find(entry => entry.stable) ?? list[0])?.version ?? ''
    const forge = loader.value === 'forge'
    versionElement('customLoaderVersionField').hidden = forge || loader.value === 'vanilla'
    versionElement('customInstallerField').hidden = !forge
    versionElement('customForgeLink').href = forgePage(minecraft)
    // A file picked for another release is of no use here.
    versionElement('customInstaller').value = ''
    showInstallerName()
    versionElement('customName').placeholder = CustomVersions.defaultName(minecraft, loader.value)
    status.textContent = failed ? overlayText('loadersFailed') : ''
    submit.disabled = forge
}

function showInstallerName(){
    versionElement('customInstallerName').textContent = versionElement('customInstaller').files[0]?.name ?? ''
}

/** Brings the launcher up to date with a changed list of the player's versions. */
async function applyCustomVersions(){
    const distro = await DistroAPI.getDistribution()
    DistroAPI.listCustomVersions()
    syncModConfigurations(distro)
    ensureJavaSettings(distro)
    return distro
}

/** The loader as the form has it. A Forge installer is taken in first, it says which build it is. */
async function chosenLoader(minecraft){
    const type = versionElement('customLoader').value
    if(type === 'vanilla') return { type }
    if(type !== 'forge') return { type, version: versionElement('customLoaderVersion').value }
    return { type, version: await importForge(minecraft) }
}

/** Takes in the Forge installer picked in the form and says which build it is. */
function importForge(minecraft){
    const file = require('electron').webUtils.getPathForFile(versionElement('customInstaller').files[0])
    return loaderClient('forge').importInstaller({ file, commonDir: ConfigManager.getCommonDirectory(), gameVersion: minecraft })
}

/**
 * @param {(id: string) => Promise<void>} [fill] Fills the game folder from a modpack. The version is listed only once it has.
 * @returns {Promise<boolean>} Whether the new version is the selected one now.
 */
async function createVersion(minecraft, name, loader, fill){
    // Also leaves the version file on disk, for a later start without a connection.
    const versionJson = await new MojangIndexProcessor(ConfigManager.getCommonDirectory(), minecraft).getVersionJson()
    const record = CustomVersions.newRecord(minecraft, name, CustomVersions.javaMajor(versionJson), loader)
    if(fill){
        record.modpack = true
        await fill(record.id)
    }
    ConfigManager.addCustomVersion(record)
    const distro = await applyCustomVersions()
    // The player may have gone on to something else meanwhile. The version waits in the list.
    if(fill && (!isOverlayVisible() || versionElement('serverSelectContent').style.display === 'none')) return false
    updateSelectedServer(distro.getServerById(record.id))
    toggleOverlay(false)
    return true
}

async function renameVersion(id, name){
    ConfigManager.renameCustomVersion(id, name)
    const distro = await applyCustomVersions()
    if(ConfigManager.getSelectedServer() === id){
        updateSelectedServer(distro.getServerById(id))
    }
    await toggleServerSelection(true)
}

async function confirmDeleteVersion(serv){
    const { id, name } = serv.rawServer
    const dir = path.join(ConfigManager.getInstanceDirectory(), id)
    const launching = ConfigManager.getSelectedServer() === id && document.getElementById('launch_details').style.display === 'flex'
    const back = () => toggleServerSelection(true)
    const running = DropinModUtil.isGameAlive(dir)
    const worlds = running || launching ? 0 : await DropinModUtil.countWorlds(dir).catch(() => '?')

    setOverlayContent(
        overlayText('deleteTitle', { name }),
        overlayText(running || launching ? 'deleteBusy' : 'deleteContent'),
        overlayText(running || launching ? 'deleteBack' : 'deleteYes'),
        overlayText('deleteBack')
    )
    if(running || launching){
        setOverlayExtras({ tone: 'warning' })
        setOverlayHandler(back)
        setDismissHandler(null)
        toggleOverlay(true)
        return
    }
    setOverlayExtras({
        tone: 'warning',
        items: [[overlayText('folder'), dir], [overlayText('worlds'), worlds]],
        option: fs.existsSync(dir) ? overlayText('deleteFiles') : ''
    })
    setOverlayHandler(async () => {
        const files = isOverlayOptionTicked()
        try {
            if(files) await fs.promises.rm(dir, { recursive: true, force: true })
        } catch(err) {
            console.error('Could not delete the version folder', err)
            setOverlayContent(overlayText('deleteTitle', { name }), overlayText('deleteFailed'), overlayText('deleteBack'))
            setOverlayExtras({ tone: 'error', detail: err.message })
            setOverlayHandler(back)
            toggleOverlay(true)
            return
        }
        ConfigManager.removeCustomVersion(id)
        const distro = await applyCustomVersions()
        if(ConfigManager.getSelectedServer() === id){
            updateSelectedServer(distro.getMainServer())
        }
        await back()
    })
    setDismissHandler(back)
    toggleOverlay(true, true)
}

// The launcher may have been closed in the middle of an install. A new pack file waits for this.
packFiles = PackInstall.sweep(ConfigManager.getInstanceDirectory())
    .then(() => fs.promises.rm(PackInstall.packFile(ConfigManager.getInstanceDirectory()), { force: true }))
    .catch(err => console.error('Could not remove an unfinished install', err))

/* Modpacks on Modrinth */

const modpackBrowser = createBrowser('modpack', {
    query: () => ({ type: 'modpack', gameVersion: versionElement('modpackMinecraft').value, showing: '', empty: overlayText('packsNone') }),
    // A pack can be installed any number of times.
    identify: async () => () => {},
    installed: () => new Map(),
    install: openProject
})
// settings.js ran before this sort list was on the page.
bindSettingsSelect()

async function browseModpacks(){
    const minecraft = versionElement('modpackMinecraft')
    if(minecraft.options.length === 0) minecraft.append(new Option(overlayText('anyMinecraft'), ''))
    modpackBrowser.open()
    if(minecraft.options.length > 1) return
    const releases = await playableReleases()
    // Opened twice while Mojang answered, it is still one list.
    if(releases && minecraft.options.length === 1) minecraft.append(...releases.map(id => new Option(id, id)))
}

versionElement('versionTabPacks').onclick = () => showVersionPane('packs')
versionElement('modpackMinecraft').onchange = () => modpackBrowser.reset()
versionElement('customPackVersion').onchange = loadPackVersion

versionElement('versionTabOfficial').onclick = () => showVersionPane('official')
versionElement('versionTabCustom').onclick = () => showVersionPane('custom')
versionElement('customNew').onclick = () => openCustomForm()
versionElement('customBack').onclick = () => packInstall ? packInstall.abort() : showVersionPane(versionPane)
versionElement('customPackPick').onclick = () => versionElement('customPackFile').click()
versionElement('customPackFile').onchange = async e => {
    const [picked] = e.target.files
    if(!picked) return
    const file = require('electron').webUtils.getPathForFile(picked)
    // Picking the same file again should count as a change.
    e.target.value = ''
    versionElement('customPackPick').disabled = true
    await openPack(file).finally(() => versionElement('customPackPick').disabled = false)
}
versionElement('customMinecraft').onchange = showLoaderChoices
versionElement('customLoader').onchange = showLoaderChoices
versionElement('customInstallerPick').onclick = () => versionElement('customInstaller').click()
versionElement('customInstaller').onchange = e => {
    showInstallerName()
    versionElement('customStatus').textContent = ''
    versionElement('customSubmit').disabled = !e.target.files.length
}
versionElement('customForm').onsubmit = async e => {
    e.preventDefault()
    const name = versionElement('customName').value
    const submit = versionElement('customSubmit')
    submit.disabled = true
    versionElement('customStatus').textContent = renamedVersion ? '' : overlayText('creating')
    try {
        if(openedPack){
            await installPack(openedPack, name)
        } else if(renamedVersion){
            await renameVersion(renamedVersion, name)
        } else {
            const minecraft = versionElement('customMinecraft').value
            const from = versionElement('customCopyFrom').value
            await createVersion(minecraft, name, await chosenLoader(minecraft))
            // The version is made by now, so a failure here is not one of saving it.
            if(from) await copyIntoNewVersion(from).catch(err => console.error('Could not copy into the new version', err))
        }
    } catch(err) {
        if(err.name !== 'AbortError') console.error('Could not save the version', err)
        versionElement('customStatus').textContent = installerError(err) ?? (openedPack ? packError(err) : overlayText('createFailed'))
        submit.disabled = false
    }
}
