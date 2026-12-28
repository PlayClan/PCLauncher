/**
 * The player's own versions in the version select of overlay.ejs.
 * Names are set with textContent here, never as HTML.
 */

const ModPack = require('./assets/js/mrpack')
const PackInstall = require('./assets/js/packinstall')
const PackExport = require('./assets/js/packexport')
const ModrinthApp = require('./assets/js/modrinthapp')

// The tab that is open, and that the form goes back to.
let versionPane = 'official'
// The version being renamed, or null while the form makes a new one.
let renamedVersion = null
// The modpack the form is about, null for any other version. file and pack, which is what was read from it,
// are missing while a pack from Modrinth is on its way. Such a one also has its source, the versions there and
// the version picked. update is the player's version it goes into, when it is not to be a new one.
// It can also hold the instances of the Modrinth App, then instance is the picked one and holds what is in it.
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
    if(pane !== 'packs') return
    showModrinthState()
    versionElement('modpackCheckText').textContent = modText('checksOff')
    if(checksItself()) checkModpackUpdates().catch(err => console.warn('Could not look for modpack updates', err))
    if(!versionElement('modpackSearch').hidden) browseModpacks()
}

/** Shows the picture of a version. A modpack has its own, also without a connection once it was seen. */
function showVersionIcon(image, { rawServer }){
    const plain = !rawServer.modpack || rawServer.icon === CustomVersions.BLOCK_ICON
    image.classList.toggle('packIcon', !plain)
    image.onerror = () => {
        image.onerror = null
        image.classList.remove('packIcon')
        image.src = CustomVersions.BLOCK_ICON
    }
    image.src = (!plain && modCache.lookup(rawServer.modpack.project)?.icon) || rawServer.icon
}

/** Asks to use Modrinth over the version select, which then comes back. Null when another dialog did. */
async function askInVersionSelect(){
    if(modrinthOn()) return true
    const answer = await askForModrinth()
    if(answer !== null) toggleOverlay(true, true, 'serverSelectContent')
    // Now the installed packs can be checked for updates.
    if(answer) showVersionPane('packs')
    return answer
}

/** With packs of their own the player sees those first, and searches when they ask for it. */
function showPackSearch(open){
    versionElement('modpackSearch').hidden = !open
    versionElement('modpackSearchTitle').hidden = !open
    versionElement('modpackSearchOpen').hidden = open
}

function populateCustomListings(distro){
    const hasApp = ModrinthApp.findDir() != null
    for(const button of document.querySelectorAll('.importApp')) button.hidden = !hasApp
    const selected = ConfigManager.getSelectedServer()
    const rowOf = serv => {
        const { id, name, description, minecraftVersion, version } = serv.rawServer
        const element = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text })

        const listing = element('button', 'serverListing')
        listing.setAttribute('servid', id)
        listing.toggleAttribute('selected', id === selected)
        const image = Object.assign(element('img', 'serverListingImg'), { alt: '' })
        showVersionIcon(image, serv)
        const info = element('div', 'serverListingInfo')
        info.append(element('div', 'serverListingVersion', minecraftVersion), element('div', 'serverListingRevision', version))
        if(ConfigManager.getPlayTime(id) >= 60) info.append(element('div', 'serverListingPlayed', playTimeText(ConfigManager.getPlayTime(id))))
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
        // Shown once Modrinth has a newer version.
        const update = element('button', 'customAction packUpdate', overlayText('update'))
        update.hidden = true
        update.dataset.update = id
        row.append(listing, update,
            action('↗', overlayText('share'), () => askToShare(serv)),
            action('✎', overlayText('rename'), () => openCustomForm(serv)),
            action('✕', overlayText('remove'), () => confirmDeleteVersion(serv)))
        return row
    }
    const own = distro.servers.filter(serv => serv.rawServer.custom)
    const packs = own.filter(serv => serv.rawServer.modpack)
    versionElement('modpackInstalledList').replaceChildren(...packs.map(rowOf))
    versionElement('modpackInstalled').hidden = packs.length === 0
    showPackSearch(packs.length === 0 && modrinthOn())
    const rows = own.filter(serv => !serv.rawServer.modpack).map(rowOf)
    if(rows.length === 0){
        rows.push(Object.assign(document.createElement('p'), { className: 'customEmpty', textContent: overlayText('emptyCustom') }))
    }
    versionElement('customSelectListScrollable').replaceChildren(...rows)
}

/**
 * @param {Object} [serv] The version to rename. Without it the form makes a new one.
 * @param {Object} [opened] The modpack to install or update instead, see openedPack.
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
    versionElement('customInstanceField').hidden = !openedPack?.instances
    versionElement('customNameField').hidden = Boolean(openedPack?.update)
    versionElement('customProgress').hidden = true
    versionElement('customBack').textContent = overlayText('back')
    name.value = serv?.rawServer.name ?? ''
    name.placeholder = serv?.rawServer.minecraftVersion ?? ''
    submit.textContent = overlayText(renamedVersion ? 'save' : openedPack?.update ? 'update' : openedPack?.instances ? 'import' : openedPack ? 'install' : 'create')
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
    // The file lists where its mods are, most often on Modrinth.
    if(ModPack.usesModrinth(pack) && !await askInVersionSelect()) return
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
    await openCustomForm(null, { source: { project: hit.project_id, icon: hit.icon_url } })
    const opened = openedPack
    const status = versionElement('customStatus')
    versionElement('customSubmit').disabled = true
    status.textContent = overlayText('loadingVersions')
    try {
        const listed = await modrinth.projectVersions(hit.project_id, undefined, versionElement('modpackMinecraft').value)
        if(openedPack !== opened) return
        opened.versions = CustomVersions.playerPacks(listed)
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
    await chooseModpackVersion(Modrinth.preferredVersion(opened.versions))
}

/**
 * Asks Modrinth about the installed packs and shows Update on those with a newer version.
 *
 * @returns {Promise<number>} How many have one.
 */
async function checkModpackUpdates(){
    const { servers } = await DistroAPI.getDistribution()
    const found = await Promise.all(ConfigManager.getCustomVersions().filter(record => record.modpack?.project).map(async record => {
        const versions = await modrinth.projectVersions(record.modpack.project)
        const newest = CustomVersions.packUpdate(versions, record)
        const button = document.querySelector(`[data-update="${record.id}"]`)
        if(!newest || !button) return
        button.hidden = false
        button.title = `${record.modpack.number} \u2192 ${newest.version_number}`
        button.onclick = () => openPackUpdate(servers.find(serv => serv.rawServer.id === record.id), versions, newest)
        return true
    }))
    return found.filter(Boolean).length
}

/** Opens the form to bring an installed pack to another version, with the one to offer picked. */
async function openPackUpdate(serv, versions, newest){
    const { modpack, loader } = serv.rawServer
    await openCustomForm(null, {
        update: serv,
        source: modpack,
        versions: CustomVersions.playerPacks(versions).filter(({ id, loaders }) => id !== modpack.version && (loader === 'vanilla' || loaders.includes(loader)))
    })
    await chooseModpackVersion(newest)
}

/** Lists the versions of the pack on Modrinth and fetches one of them. */
async function chooseModpackVersion(version){
    const select = versionElement('customPackVersion')
    select.replaceChildren(...openedPack.versions.map(({ id, version_number: number, game_versions: games, version_type: type }) =>
        new Option([number, `Minecraft ${games.join(', ')}`, type !== 'release' && modText(`type_${type}`)].filter(Boolean).join(' \u00b7 '), id)))
    select.value = version.id
    versionElement('customPackVersionField').hidden = false
    await loadPackVersion()
}

/** Fetches the picked version of the pack and shows what is in it. */
async function loadPackVersion(){
    const opened = openedPack
    const version = opened.versions.find(({ id }) => id === versionElement('customPackVersion').value)
    opened.version = version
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
        // An update downloads only what has changed.
        ...(openedPack.update ? [] : [[overlayText('packSize'), fileSize(total(pack.files))]])
    ].flatMap(([label, value]) => [el('dt', { textContent: label }), el('dd', { textContent: value })]))
    versionElement('customPack').hidden = false
    const unchecked = ModPack.unchecked(pack)
    versionElement('customPackNotice').textContent = overlayText('packNotice', { count: unchecked })
    versionElement('customPackNotice').hidden = unchecked === 0
    const from = openedPack.update?.rawServer.minecraftVersion
    versionElement('customUpdateNotice').hidden = !openedPack.update
    versionElement('customUpdateNotice').textContent = [overlayText('updateNotice'),
        from !== pack.minecraft && overlayText('updateMinecraft', { from, to: pack.minecraft })].filter(Boolean).join(' ')

    // A name the player typed stays when another version of the pack is picked.
    versionElement('customName').value ||= pack.name
    showNeeds(pack)
}

/** Asks for the Forge installer when a pack or an instance needs one that is not here yet. */
function showNeeds(wanted){
    const { minecraft, loader: { type } } = wanted
    versionElement('customName').placeholder = CustomVersions.defaultName(minecraft, type)
    const asks = type === 'forge' && !keptForgeBuild(wanted)
    versionElement('customInstallerField').hidden = !asks
    versionElement('customSubmit').disabled = asks
    if(!asks) return
    versionElement('customForgeLink').href = forgePage(minecraft)
    showInstallerName()
}

/* The Modrinth App. */

/** Offers what the app has. From the settings, the version select is not open yet. */
async function openInstances(fromSettings = false){
    let instances
    try {
        instances = ModrinthApp.listInstances(ModrinthApp.findDir())
        const releases = await playableReleases()
        for(const instance of instances) if(releases && !releases.includes(instance.minecraft)) instance.loader = null
    } catch(err) {
        console.error('Could not read the Modrinth App', err)
    }
    const usable = instances?.filter(instance => instance.loader)
    if(!usable?.length){
        const pane = versionPane
        setOverlayContent(overlayText('importTitle'), overlayText(instances ? 'importNone' : 'importUnreadable'), overlayText('deleteBack'))
        setOverlayExtras({ tone: instances ? 'info' : 'error' })
        setOverlayHandler(async () => {
            if(fromSettings) return toggleOverlay(false)
            await toggleServerSelection(true)
            showVersionPane(pane)
        })
        toggleOverlay(true)
        return
    }
    // Without it a modpack is copied just the same, but cannot be updated here.
    const asks = !modrinthOn() && usable.some(instance => instance.project)
    if(asks && await askForModrinth() === null) return
    await openCustomForm(null, { instances })
    if(fromSettings || asks) toggleOverlay(true, true, 'serverSelectContent')
    versionElement('customInstance').replaceChildren(...instances.map((instance, i) => {
        const option = new Option(instance.loader ? instance.name : `${instance.name} (${overlayText('importUnsupported')})`, i)
        option.disabled = !instance.loader
        return option
    }))
    versionElement('customInstance').value = instances.indexOf(usable[0])
    await showInstance()
}

/** How a version is started, as rows for a dialog. Values can be secret, so of the environment only the names are shown. */
const launchItems = ({ memory, java, args, env, fullscreen, width, height }) => [
    memory && [overlayText('launchMemory'), `${Number((memory / 1024).toFixed(1))} GB`],
    java && [overlayText('launchJava'), java],
    args && [overlayText('launchArgs'), args.join(' ')],
    env && [overlayText('launchEnv'), Object.keys(env).join(', ')],
    fullscreen ? [overlayText('launchWindow'), overlayText('launchFullscreen')] : width && [overlayText('launchWindow'), `${width} \u00d7 ${height}`]
].filter(Boolean)

/** Shows what the picked instance holds. */
async function showInstance(){
    const opened = openedPack
    const instance = opened.instances[versionElement('customInstance').value]
    opened.instance = null
    versionElement('customSubmit').disabled = true
    versionElement('customPack').hidden = true
    versionElement('customInstallerField').hidden = true
    // An installer picked for another instance is of no use here.
    versionElement('customInstaller').value = ''
    versionElement('customName').value = CustomVersions.cleanName(instance.name)
    versionElement('customStatus').textContent = overlayText('packPreparing')
    let held
    try {
        held = await ModrinthApp.inspect(instance)
    } catch(err) {
        console.error('Could not look into an instance', err)
    }
    if(openedPack !== opened || instance !== opened.instances[versionElement('customInstance').value]) return
    versionElement('customStatus').textContent = held ? '' : overlayText('importUnreadable')
    if(!held) return
    opened.instance = instance
    versionElement('customPackItems').replaceChildren(...[
        ['Minecraft', instance.minecraft],
        [overlayText('packLoader'), [CustomVersions.LOADERS[instance.loader.type], instance.loader.version].filter(Boolean).join(' ')],
        [overlayText('packMods'), held.mods],
        [overlayText('worlds'), held.worlds],
        [Lang.queryJS('settings.mapSize'), fileSize(held.size)],
        ...launchItems(instance.launch)
    ].flatMap(([label, value]) => [el('dt', { textContent: label }), el('dd', { textContent: value })]))
    versionElement('customPackNotice').hidden = !instance.launch.hooks
    versionElement('customPackNotice').textContent = overlayText('importHooks')
    versionElement('customUpdateNotice').hidden = false
    versionElement('customUpdateNotice').textContent = overlayText(instance.project && modrinthOn() ? 'importPackNotice' : 'importNotice')
    versionElement('customPack').hidden = false
    showNeeds(instance)
}

/**
 * What an instance's modpack is on Modrinth, so this launcher can update it from there.
 *
 * @returns {Promise<{record?: Object|true, origin?: {file: string, pack: Object}, source?: {project: string, icon: string}}>}
 */
async function instanceOrigin(instance, signal){
    if(!instance.project) return { record: instance.fromPack || undefined }
    if(!modrinthOn()) return { record: true }
    const [[project], version] = await Promise.all([modrinth.projects([instance.project]), modrinth.version(instance.packVersion).catch(err => {
        // Taken down since. Its files are here all the same.
        if(err.code === 'notfound') return null
        throw err
    })])
    signal.throwIfAborted()
    if(!project || !version) return { record: true }
    const { filename, url, hashes } = Modrinth.primaryFile(version)
    const file = PackInstall.packFile(ConfigManager.getInstanceDirectory())
    // The pack shown before this may still be on its way out.
    await packFiles
    await PackInstall.download({ path: filename, urls: [url], sha512: hashes.sha512 }, file, { userAgent, signal, received: () => {} })
    const pack = await ModPack.read(file).catch(err => {
        // The app takes some packs that this launcher does not. It plays the same, without updates.
        if(PACK_FAULTS.includes(err.code)) return null
        throw err
    })
    if(!pack) return { record: true }
    const source = { project: project.id, icon: project.icon_url }
    return { record: packRecord({ source, version }), origin: { file, pack }, source }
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

/** What is kept about where a pack came from. A pack from a file has nothing to look for updates with. */
const packRecord = ({ source, version }) => version ? {
    project: source.project, icon: source.icon,
    version: version.id, number: version.version_number, type: version.version_type, date: version.date_published
} : true

/** Fabric and Quilt run older mods on a newer loader, so one the player has already updated stays. */
function newerLoader(pack, { loader, loaderVersion }){
    return pack.type === loader && CustomVersions.modLoaders(loader).includes('fabric') && ModCompat.matches(loaderVersion, `>${pack.version}`)
        ? { type: loader, version: loaderVersion } : pack
}

/** Brings one of the player's modpacks to the version in the form. */
async function updatePack(opened, options){
    const { pack, update: serv } = opened
    const ctx = modContext(serv)
    if(isGameRunning || DropinModUtil.isGameAlive(ctx.instanceDir)) throw Object.assign(new Error('The game is running.'), { code: 'running' })
    const { id } = serv.rawServer
    const loader = newerLoader(await packLoader(pack), serv.rawServer)
    // Also leaves the version file on disk, for a later start without a connection.
    const versionJson = await new MojangIndexProcessor(ConfigManager.getCommonDirectory(), pack.minecraft).getVersionJson()
    await changeMods(async () => {
        const { items } = await identify(readInventory(ctx))
        const projects = new Map(items.filter(projectOf).map(item => [path.relative(ctx.instanceDir, item.path).replaceAll(path.sep, '/'), projectOf(item)]))
        await PackInstall.update({ ...options, id, projects })
        ConfigManager.updateCustomPack(id, { minecraft: pack.minecraft, loader, java: CustomVersions.javaMajor(versionJson), modpack: packRecord(opened) })
    })
    const distro = await applyCustomVersions()
    if(ConfigManager.getSelectedServer() === id) updateSelectedServer(distro.getServerById(id))
}

async function installModpack(opened, name){
    const { file, pack, update, instance } = opened
    let { source } = opened
    const bar = versionElement('customProgress')
    const status = versionElement('customStatus')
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
        const options = {
            file, pack, userAgent, signal: packInstall.signal, instancesDir: ConfigManager.getInstanceDirectory(),
            onProgress: ({ done, total, received, size }) => {
                const finished = done === total
                if(!finished && Date.now() - shown < 100) return
                shown = Date.now()
                bar.value = finished ? 100 : size ? Math.min(99, received / size * 100) : done / total * 100
                status.textContent = finished ? overlayText('packUnpacking')
                    : overlayText(instance ? 'importCopying' : 'packDownloading', { done, total, received: fileSize(received), size: fileSize(size) })
            }
        }
        if(instance){
            if(ModrinthApp.isPlaying(ModrinthApp.findDir())) throw Object.assign(new Error('The game is running.'), { code: 'playing' })
            const loader = await packLoader(instance)
            const { record, origin, source: from } = await instanceOrigin(instance, options.signal)
            source = from
            selected = await createVersion(instance.minecraft, name, loader, record, async id => {
                await ModrinthApp.copy({ ...options, instance, origin, id })
                return instance.launch
            })
        } else if(update) await updatePack(opened, options)
        else selected = await createVersion(pack.minecraft, name, await packLoader(pack), packRecord(opened), id => PackInstall.install({ ...options, id }))
    } finally {
        packInstall = null
        lock(false)
    }
    leavePack()
    if(source) modCache.remember(modrinth, [{ id: source.project, title: name, iconUrl: source.icon }]).catch(err => console.warn('Could not save the picture of a modpack', err))
    // The version select may be opening again just now, with the form still in it.
    if(selected) return
    await prepareServerSelectionList()
    if(update) showVersionPane('packs')
}

function packError(err){
    if(err.name === 'AbortError') return ''
    if(err.code === 'running') return modText('gameRunning')
    if(err.code === 'playing') return overlayText('importPlaying')
    if(err.code === 'ENOSPC') return overlayText('packSpace')
    if(err.code === 'download') return overlayText('packDownload', { file: err.detail })
    if(openedPack?.instances) return ERRORS[err.code] ? errorText(err) : overlayText('importFailed')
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
 * @param {Object|true} [modpack] Where the modpack came from, see packRecord.
 * @param {(id: string) => Promise<void>} [fill] Fills the game folder from a modpack. The version is listed only once it has.
 * @returns {Promise<boolean>} Whether the new version is the selected one now.
 */
async function createVersion(minecraft, name, loader, modpack, fill){
    // Also leaves the version file on disk, for a later start without a connection.
    const versionJson = await new MojangIndexProcessor(ConfigManager.getCommonDirectory(), minecraft).getVersionJson()
    const record = CustomVersions.newRecord(minecraft, name, CustomVersions.javaMajor(versionJson), loader)
    let launch
    if(fill){
        record.modpack = modpack
        launch = await fill(record.id)
    }
    ConfigManager.addCustomVersion(record)
    const distro = await applyCustomVersions()
    if(launch) ConfigManager.importLaunchSettings(record.id, launch)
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

/** Offers to save a version as a modpack file. */
function askToShare(serv){
    const { name, minecraftVersion, loader, loaderVersion } = serv.rawServer
    const pane = versionPane
    const back = async () => {
        await toggleServerSelection(true)
        showVersionPane(pane)
    }
    setOverlayContent(overlayText('shareTitle', { name }), overlayText('shareContent'), overlayText('shareSave'), overlayText('deleteBack'))
    setOverlayExtras({
        items: [['Minecraft', minecraftVersion], [overlayText('packLoader'), [CustomVersions.LOADERS[loader], loaderVersion].filter(Boolean).join(' ')]],
        option: overlayText('shareSettings')
    })
    setOverlayHandler(async () => {
        const settings = isOverlayOptionTicked()
        const { filePath } = await remote.dialog.showSaveDialog(remote.getCurrentWindow(), {
            defaultPath: path.join(remote.app.getPath('downloads'), `${name.replace(/[\\/:*?|]/g, '').replace(/^\.+/, '') || minecraftVersion}.mrpack`),
            filters: [{ name: overlayText('packRow'), extensions: ['mrpack'] }]
        })
        if(filePath) shareVersion(serv, filePath, settings, back)
    })
    setDismissHandler(back)
    toggleOverlay(true, true)
}

async function shareVersion(serv, to, settings, back){
    const { id, name, minecraftVersion: minecraft, loader, loaderVersion } = serv.rawServer
    const title = overlayText('shareTitle', { name })
    setOverlayContent(title, overlayText('shareWorking'), overlayText('deleteBack'))
    setOverlayExtras({ busy: true })
    toggleOverlay(true)
    try {
        // Waits for a mod that is being downloaded.
        const { linked, inside, skipped, size } = await changeMods(() => PackExport.write({
            dir: path.join(ConfigManager.getInstanceDirectory(), id), name, minecraft, loader: { type: loader, version: loaderVersion }, settings, to,
            version: new Date().toLocaleDateString('sv-SE'),
            // Without Modrinth every mod goes into the file itself.
            lookup: async hashes => modrinthOn() ? modrinth.versionsByHash(hashes) : {}
        }))
        setOverlayContent(title, overlayText('shareDone'), overlayText('shareShow'), overlayText('deleteBack'))
        setOverlayExtras({
            tone: 'success',
            items: [
                [overlayText('shareLinked'), linked],
                [overlayText('shareInside'), inside],
                [overlayText('shareSize'), fileSize(size)],
                ...(skipped.length ? [[overlayText('shareSkipped'), skipped.join(', ')]] : [])
            ]
        })
        setOverlayHandler(() => shell.showItemInFolder(to))
        setDismissHandler(back)
        toggleOverlay(true, true)
    } catch(err) {
        console.error('Could not save the version as a modpack', err)
        const known = ERRORS[err.code] ? errorText(err) : err.code === 'tooLarge' ? overlayText('shareTooLarge') : err.code === 'ENOSPC' ? overlayText('packSpace') : null
        setOverlayContent(title, known ?? overlayText('shareFailed'), overlayText('deleteBack'))
        setOverlayExtras({ tone: 'error', detail: known ? '' : err.message.split(',')[0] })
        setOverlayHandler(back)
        toggleOverlay(true)
    }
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

const openPackSearch = async () => {
    if(!await askInVersionSelect()) return
    showPackSearch(true)
    browseModpacks()
}
versionElement('modpackSearchOpen').onclick = openPackSearch
versionElement('modpackCheckNow').onclick = async ({ currentTarget: button }) => {
    const text = versionElement('modpackCheckText')
    button.disabled = true
    text.textContent = modText('checking')
    try {
        const count = await checkModpackUpdates()
        text.textContent = count ? overlayText('packUpdatesFound', { count }) : overlayText('packsUpToDate')
    } catch(err) {
        console.warn('Could not look for modpack updates', err)
        text.textContent = errorText(err)
    }
    button.disabled = false
}
versionElement('versionTabPacks').onclick = () => {
    showVersionPane('packs')
    if(!modrinthOn() && versionElement('modpackInstalled').hidden) openPackSearch()
}
versionElement('modpackMinecraft').onchange = () => modpackBrowser.reset()
versionElement('customPackVersion').onchange = loadPackVersion

versionElement('versionTabOfficial').onclick = () => showVersionPane('official')
versionElement('versionTabCustom').onclick = () => showVersionPane('custom')
versionElement('customNew').onclick = () => openCustomForm()
versionElement('customInstance').onchange = showInstance
for(const button of document.querySelectorAll('.importApp')) button.onclick = () => openInstances()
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
            await installModpack(openedPack, name)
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
