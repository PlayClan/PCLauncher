/**
 * Script for the Mods tab of settings.ejs: the installed mods, Modrinth, and the
 * clash check that runs before the game starts.
 *
 * Names and descriptions from Modrinth or from jar files are untrusted and this
 * window has Node access, so they are only ever set as text.
 */
const Modrinth   = require('./assets/js/modrinth')
const ModStore   = require('./assets/js/modstore')
const ModCompat  = require('./assets/js/modcompat')
const ModCache   = require('./assets/js/modcache')
const FabricLoader = require('./assets/js/fabricloader')
const InstallerLoader = require('./assets/js/installerloader')
const nodeCrypto = require('crypto')

const loggerMods = LoggerUtil.getLogger('Mods')
const userAgent = `PlayClan/PCLauncher/${remote.app.getVersion()} (github.com/PlayClan/PCLauncher)`
const modrinthOn = () => ConfigManager.getUseModrinth()
// Whether updates are looked for without the player asking.
const checksItself = () => modrinthOn() && ConfigManager.getCheckModUpdates()
const modrinth = Modrinth.createClient({ userAgent, allowed: modrinthOn })
const loaderClients = {}
const loaderClient = type => loaderClients[type] ??=
    (CustomVersions.usesInstaller(type) ? InstallerLoader : FabricLoader).createClient({ userAgent, type })

const modCache = ModCache.createCache(path.join(ConfigManager.getLauncherDirectory(), 'modrinth-cache'))

const MOD_SORTS = ['downloads', 'relevance', 'follows', 'updated', 'newest']
const MOD_PAGE = 20

// What the Mods tab currently shows. online is null until Modrinth has answered.
let modView = { ctx: null, items: [], online: null, generation: 0 }
let modBusy = false
// Changes to mod and pack files run one after another, and a launch waits for them.
let modChanges = Promise.resolve()
let pendingChanges = 0

function changeMods(task){
    pendingChanges++
    const run = modChanges.then(task).finally(() => pendingChanges--)
    modChanges = run.catch(() => {})
    return run
}

// How far each file of a running update is, by path: waiting, downloading, ready or done.
const rowSteps = new Map()
// The line above the list while a mod update runs.
let updateLine = ''

const byId = id => document.getElementById(id)
const modText = (key, values) => Lang.queryJS(`mods.${key}`, values)

function el(tag, props = {}, ...children){
    const node = Object.assign(document.createElement(tag), props)
    node.append(...children.filter(Boolean))
    return node
}

/* What is installed */

function modContext(serv){
    const fabric = serv.modules.find(m => m.rawModule.type === Type.Fabric)
    const instanceDir = path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id)
    const gameVersion = serv.rawServer.minecraftVersion
    const libraryDir = path.join(ConfigManager.getCommonDirectory(), 'libraries')
    // A version the player made chose its loader when it was made, so nothing newer is offered for it.
    const chosen = serv.rawServer.loader === 'fabric' ? serv.rawServer.loaderVersion : undefined
    const packLoader = fabric?.mavenComponents.version ?? chosen
    const newerLoader = fabric && FabricLoader.active(instanceDir, libraryDir, gameVersion, packLoader)
    const loader = CustomVersions.loaderOf(serv)
    // Quilt stands in for Fabric Loader, under a version number that says nothing here.
    const fabricloader = loader === 'quilt' ? 'unknown' : newerLoader?.version ?? packLoader
    return {
        serv,
        instanceDir,
        gameVersion,
        modsDir: path.join(instanceDir, 'mods'),
        loader,
        loaders: CustomVersions.modLoaders(loader),
        libraryDir,
        packLoader,
        environment: { minecraft: gameVersion, ...(fabricloader && { fabricloader }) }
    }
}

const fileCache = new Map()

// Reading a jar is slow enough to do once, until the file changes.
async function fileFact(file, kind, read){
    const { size, mtimeMs } = await fs.promises.stat(file)
    const key = `${kind} ${file} ${size} ${mtimeMs}`
    if(!fileCache.has(key)) fileCache.set(key, await read(file))
    return fileCache.get(key)
}

const sha1Of = file => fileFact(file, 'sha1', async () => {
    const hash = nodeCrypto.createHash('sha1')
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
    return hash.digest('hex')
})

const metaOf = file => fileFact(file, 'meta', ModCompat.readModMetadata)

function readInventory(ctx){
    const config = ConfigManager.getModConfiguration(ctx.serv.rawServer.id).mods
    const resolved = ProcessBuilder.prototype.resolveModConfiguration(config, ctx.serv.modules)
    const enabled = new Set([...resolved.fMods, ...resolved.lMods].map(m => m.getVersionlessMavenIdentifier()))
    const overrides = ctx.loader === 'fabric' ? ModStore.overridePaths(ctx.instanceDir, ctx.serv.modules) : new Map()
    const saved = ModStore.load(ctx.instanceDir).overrides

    const pack = ModStore.flattenMods(ctx.serv.modules).map(mdl => {
        const key = mdl.getVersionlessMavenIdentifier()
        const file = overrides.get(key) ?? mdl.getPath()
        const project = Modrinth.projectOfUrl(mdl.rawModule.artifact.url)
        const exists = fs.existsSync(file)
        return {
            key,
            kind: 'pack',
            name: mdl.rawModule.name,
            version: (overrides.has(key) && saved[key].version) || mdl.mavenComponents.version,
            project,
            cacheId: project ?? (exists ? ModCache.fileId(file) : null),
            required: mdl.getRequired().value,
            enabled: enabled.has(key),
            md5: mdl.rawModule.artifact.MD5,
            path: file,
            packPath: mdl.getPath(),
            updated: overrides.has(key),
            exists
        }
    })

    const added = DropinModUtil.scanForDropinMods(ctx.modsDir, ctx.gameVersion).map(dropin => ({
        key: dropin.fullName,
        kind: 'added',
        name: dropin.name.replace(/\.(jar|zip|litemod)$/, ''),
        required: false,
        enabled: !dropin.disabled,
        path: path.join(ctx.modsDir, dropin.fullName),
        cacheId: ModCache.fileId(path.join(ctx.modsDir, dropin.fullName)),
        exists: true,
        // Fabric only reads jars lying directly in the mods folder.
        unused: ctx.loader === 'fabric' && (dropin.ext !== 'jar' || dropin.fullName.includes(path.sep))
    }))

    // A jar made for several loaders says things about Fabric that must not count on NeoForge or Forge.
    const fabricRules = ctx.loaders.includes('fabric')
    return [...pack, ...added].map(item => ({ ...item, fabricRules }))
}

const stagedMeta = (ctx, file) => ctx.loaders.includes('fabric') ? ModCompat.readModMetadata(file) : null

async function withMetadata(items){
    return Promise.all(items.map(async item => ({
        ...item,
        meta: item.exists && item.fabricRules ? await metaOf(item.path) : null,
        packMeta: item.updated && fs.existsSync(item.packPath) ? await metaOf(item.packPath) : null
    })))
}

/** Ask Modrinth what each installed file is. Adds sha1 and version to the items. */
async function identify(items){
    const hashed = await Promise.all(items.map(async item => ({ ...item, sha1: item.exists ? await sha1Of(item.path) : null })))
    const current = await modrinth.versionsByHash(hashed.map(i => i.sha1).filter(Boolean))
    return { items: hashed.map(item => ({ ...item, current: current[item.sha1] })), current }
}

// What a file is, once it was asked about; before that, what its address says.
const projectOf = item => item.current?.project_id ?? item.project

function installedProjects(items){
    const projects = new Map()
    for(const item of items.filter(projectOf)){
        projects.set(projectOf(item), { enabled: item.enabled || Boolean(projects.get(projectOf(item))?.enabled) })
    }
    return projects
}

function setPackValue(mods, key, on){
    for(const [id, value] of Object.entries(mods)){
        if(id === key){
            if(value != null && typeof value === 'object') value.value = on
            else mods[id] = on
            return true
        }
        if(value?.mods && setPackValue(value.mods, key, on)) return true
    }
    return false
}

async function setModEnabled(ctx, item, on){
    if(item.kind === 'added'){
        await DropinModUtil.toggleDropinMod(ctx.modsDir, item.key, on)
    } else {
        const serverId = ctx.serv.rawServer.id
        const config = ConfigManager.getModConfiguration(serverId)
        setPackValue(config.mods, item.key, on)
        ConfigManager.setModConfiguration(serverId, config)
        ConfigManager.save()
    }
}

/* Dialogs */

// Title and description are read as HTML: only the launcher's own text goes there.
function modDialog(title, description, items = []){
    setOverlayContent(title, description, Lang.queryJS('settings.ok'))
    setOverlayExtras({ tone: 'warning', items })
    setOverlayHandler(null)
    toggleOverlay(true)
}

/** Says so when Minecraft is using these files, which must not change under it. */
function refuseWhileRunning({ instanceDir }){
    if(!isGameRunning && !DropinModUtil.isGameAlive(instanceDir)) return false
    modDialog(Lang.queryJS('landing.gameRunningTitle'), modText('gameRunning'))
    return true
}

/* Downloading a version before its first start */

// By server id: the percentage downloaded, null while the files are being checked.
const versionDownloads = new Map()

/** The check and download a launch runs, without the launch. */
async function repairVersion(serverId, onProgress){
    // PatientRepair and repairFailure come from landing.js.
    const repair = new PatientRepair(ConfigManager.getCommonDirectory(), ConfigManager.getInstanceDirectory(),
        ConfigManager.getLauncherDirectory(), serverId, DistroAPI.isDevMode())
    repair.spawnReceiver()
    const child = repair.childProcess
    const failed = repairFailure(child)
    try {
        const invalid = await Promise.race([repair.verifyFiles(() => {}), failed])
        if(invalid) await Promise.race([repair.download(onProgress), failed])
    } finally {
        if(child.connected) repair.destroyReceiver()
    }
}

/** Queued with the mod changes, so that a launch waits for it. */
async function downloadVersion(serverId){
    if(versionDownloads.has(serverId)) return
    const step = percent => {
        versionDownloads.set(serverId, percent)
        drawStartNotes()
    }
    step(null)
    try {
        await changeMods(() => repairVersion(serverId, step))
    } catch(err) {
        loggerMods.warn('Could not download the version.', err)
        modDialog(modText('errorTitle'), modText('downloadFailed'))
    } finally {
        versionDownloads.delete(serverId)
        drawStartNotes()
    }
    await refreshModsTab()
    await refreshPacksTab()
}

/** The notice over a version that is not downloaded, with the button that does it. */
function drawStartNote(prefix, serverId, missing){
    const note = byId(`${prefix}StartNote`)
    note.hidden = !missing
    const percent = versionDownloads.get(serverId)
    const busy = versionDownloads.has(serverId)
    const button = note.querySelector('button')
    button.disabled = busy
    button.textContent = !busy ? modText('download') : percent == null ? modText('checkingFiles') : modText('downloadingVersion', { percent })
    button.onclick = () => downloadVersion(serverId)
}

function drawStartNotes(){
    for(const [prefix, view] of [['mod', modView], ['pack', packView]]){
        const note = byId(`${prefix}StartNote`)
        if(view.ctx) drawStartNote(prefix, view.ctx.serv.rawServer.id, !note.hidden)
    }
}

function offerDownload(serverId){
    setOverlayContent(modText('notDownloadedTitle'), modText('notDownloaded'), modText('download'), Lang.queryJS('landing.cancel'))
    setOverlayExtras({ tone: 'warning' })
    setOverlayHandler(() => {
        toggleOverlay(false, false)
        downloadVersion(serverId)
    })
    setDismissHandler(() => toggleOverlay(false, false))
    toggleOverlay(true, true)
}

const ERRORS = { off: 'errorOff', offline: 'errorOffline', ratelimit: 'errorBusy', gone: 'errorGone', http: 'errorServer', notfound: 'errorServer' }
const errorText = err => modText(ERRORS[err?.code] ?? 'errorOther')

function modError(err){
    loggerMods.warn(err)
    const known = ERRORS[err.code]
    setOverlayContent(modText('errorTitle'), errorText(err), Lang.queryJS('settings.ok'))
    setOverlayExtras({ tone: 'error', detail: known ? '' : err.message })
    setOverlayHandler(null)
    toggleOverlay(true)
}

/* The player's agreement to use Modrinth */

/**
 * Tell what using Modrinth means and ask for it, unless the player has agreed already.
 *
 * @returns {Promise<boolean|null>} Whether it may be used. Null when another dialog took the place of the question.
 */
function askForModrinth(){
    if(modrinthOn()) return Promise.resolve(true)
    return new Promise(resolve => {
        setOverlayContent(modText('agreeTitle'), modText('agreeContent'), modText('agreeYes'), modText('agreeNo'))
        setOverlayReplacedHandler(() => resolve(null))
        const answer = yes => {
            setOverlayReplacedHandler(null)
            toggleOverlay(false)
            if(yes) useModrinth(true)
            resolve(yes)
        }
        setOverlayHandler(() => answer(true))
        setDismissHandler(() => answer(false))
        toggleOverlay(true, true)
    })
}

function showModrinthState(){
    byId('settingsModrinth').checked = modrinthOn()
    byId('settingsModUpdates').checked = ConfigManager.getCheckModUpdates()
    for(const note of document.querySelectorAll('.modrinthOff')) note.hidden = modrinthOn()
    for(const note of document.querySelectorAll('.checksOff')) note.hidden = !modrinthOn() || checksItself()
}

function useModrinth(on){
    ConfigManager.setUseModrinth(on)
    ConfigManager.save()
    showModrinthState()
    if(!on){
        // What it said is not offered any more, and an answer still on its way is dropped.
        const forget = view => ({
            ...view, online: null, checking: false, waiting: null, latestLoader: null, irisBuild: null,
            items: view.items.map(item => ({ ...item, current: undefined, update: undefined, held: undefined }))
        })
        modView = { ...forget(modView), generation: modView.generation + 1 }
        packView = { ...forget(packView), generation: ++packScan }
        selectPane('mod', 'Installed')
        selectPane('pack', 'Installed')
    }
    refreshUpdates()
}

/** Look at the tabs and the badge again after one of the switches changed. */
function refreshUpdates(){
    if(modView.ctx) refreshModsTab()
    if(packView.ctx) refreshPacksTab()
    // Not null, which stands for a badge that was cleared already.
    badgeFor = undefined
    DistroAPI.getDistribution().then(distro => checkForBadge(distro.getServerById(ConfigManager.getSelectedServer())))
}

function reasonText(problem, names = new Map()){
    return modText(`problem_${problem.kind}`, {
        mod: problem.mod.name,
        target: names.get(problem.target) ?? problem.target,
        wants: problem.wants === '*' ? '' : problem.wants ?? ''
    }).trim()
}

const modNames = items => new Map(items.filter(i => i.meta).map(i => [i.meta.id, i.meta.name]))

/* Before the game starts */

/** Dependencies that Modrinth can supply for mods that are missing one. */
async function findMissingDownloads(ctx, items, problems){
    const missing = problems.filter(p => p.kind === 'missing')
    if(missing.length === 0 || !modrinthOn()) return { versions: [], solved: new Set() }
    const versions = new Map(), solved = new Set()
    try {
        const known = await identify(items)
        for(const problem of missing){
            const owner = known.items.find(i => i.meta === problem.mod)
            if(!owner?.current) continue
            const plan = await ModStore.resolveInstall(modrinth, owner.current, {
                loader: ctx.loaders, gameVersion: ctx.gameVersion, installed: installedProjects(known.items)
            })
            const extra = plan.versions?.slice(1) ?? []
            if(extra.length){
                extra.forEach(v => versions.set(v.project_id, v))
                solved.add(problem.key)
            }
        }
    } catch(err) {
        loggerMods.warn('Could not look up missing mods.', err)
    }
    return { versions: [...versions.values()], solved }
}

/**
 * Ask the player what to do about the clashes. Resolves with fix, play or cancel.
 */
function askAboutClashes(rows, canFix){
    return new Promise(resolve => {
        const fix = modText(canFix ? 'fixAndPlay' : 'playAnyway')
        setOverlayContent(modText('clashTitle'), modText(canFix ? 'clashFixable' : 'clashStuck'), fix, modText('cancel'))
        setOverlayExtras({ tone: 'warning', items: rows, option: canFix ? modText('playUnchanged') : '' })
        const tick = byId('overlayOptionCheck')
        tick.onchange = () => byId('overlayAcknowledge').textContent = tick.checked ? modText('playAnyway') : fix
        const answer = choice => {
            setOverlayReplacedHandler(null)
            tick.onchange = null
            toggleOverlay(false)
            resolve(choice)
        }
        setOverlayReplacedHandler(() => {
            tick.onchange = null
            resolve('cancel')
        })
        setOverlayHandler(() => answer(canFix && !isOverlayOptionTicked() ? 'fix' : 'play'))
        setDismissHandler(() => answer('cancel'))
        toggleOverlay(true, true)
    })
}

/**
 * Check that the enabled mods load together, and offer to fix it if they do not.
 *
 * @returns {Promise<boolean>} False when the player would rather not start.
 */
async function checkModsBeforeLaunch(serv, attempt = 0){
    if(attempt === 0){
        // The game must not start while an update is still changing files.
        if(pendingChanges) setLaunchDetails(modText('finishing'))
        await modChanges
    }
    const ctx = modContext(serv)
    if(ctx.loader !== 'fabric' || attempt > 1) return true
    try {
        const items = await withMetadata(readInventory(ctx))
        // With a pack file missing every mod that needs it would look broken.
        if(items.some(i => i.enabled && !i.exists)) return true

        const active = items.filter(i => i.enabled && !i.unused && i.meta)
        const problems = ModCompat.findProblems(active.map(i => i.meta), ctx.environment)
        if(problems.length === 0) return true
        loggerMods.warn('Mod clashes:', problems.map(p => p.key))

        const downloads = await findMissingDownloads(ctx, items, problems)
        const usable = items.filter(i => !i.unused)
        const { actions, unfixed } = ModCompat.planFixes(usable, ctx.environment, downloads.solved)
        const names = modNames(items)
        const projects = downloads.versions.length
            ? await modrinth.projects(downloads.versions.map(v => v.project_id)).catch(() => [])
            : []
        const rows = [
            ...actions.map(a => [modText(`fix_${a.type}`, { name: a.item.meta?.name ?? a.item.name }), reasonText(a.problem, names)]),
            ...downloads.versions.map(v => [modText('fix_install', { name: projects.find(p => p.id === v.project_id)?.title ?? v.name }), modText('fromModrinth')]),
            ...unfixed.map(p => [modText('noFix'), reasonText(p, names)])
        ]

        const choice = await askAboutClashes(rows, actions.length + downloads.versions.length > 0)
        if(choice !== 'fix') return choice === 'play'
        if(refuseWhileRunning(ctx)) return false

        await changeMods(async () => {
            for(const { type, item } of actions){
                if(type === 'revert') ModStore.revert(ctx.instanceDir, [item.key])
                else await setModEnabled(ctx, item, type === 'enable')
            }
            if(downloads.versions.length === 0) return
            try {
                const staged = await ModStore.stage(modrinth, ctx.instanceDir, downloads.versions.map(version => ({ version })))
                await ModStore.commit(ctx.instanceDir, staged, { modsDir: ctx.modsDir, trash: trashFile })
            } catch(err) {
                loggerMods.warn('Could not download a missing mod.', err)
            }
        })
        return checkModsBeforeLaunch(serv, attempt + 1)
    } catch(err) {
        // The check is a help, it must never be what stops the game.
        loggerMods.error('The mod check failed.', err)
        return true
    }
}

const trashFile = file => DropinModUtil.deleteDropinMod(path.dirname(file), path.basename(file))

/* Installed mods */

async function selectedModContext(){
    const distro = await DistroAPI.getDistribution()
    return modContext(distro.getServerById(ConfigManager.getSelectedServer()))
}

/**
 * Read the mods of the selected version and draw them. Modrinth is only asked
 * while the tab is on screen.
 */
async function refreshModsTab(check = false){
    const ctx = await selectedModContext()
    const changed = modView.ctx?.serv.rawServer.id !== ctx.serv.rawServer.id
    if(!changed && modBusy) return
    const generation = modView.generation + 1
    ModStore.prune(ctx.instanceDir, ctx.serv.modules)
    const known = new Map(changed ? [] : modView.items.map(i => [i.path, i]))
    const items = readInventory(ctx).map(item => {
        const old = known.get(item.path)
        return { ...item, current: old?.current, update: old?.update, held: old?.held, cached: modCache.lookup(item.cacheId) }
    })
    modView = { ctx, items, online: changed ? null : modView.online, error: modView.error, latestLoader: changed ? null : modView.latestLoader, generation }
    renderInstalled()
    if(changed) modBrowser.reset()
    bindFolderDropButton(byId('settingsDropinFileSystemButton'), () => ctx.modsDir, async files => {
        if(refuseWhileRunning(ctx)) return
        DropinModUtil.addDropinMods(files, ctx.modsDir)
        await refreshModsTab()
    })
    // Not awaited, opening the settings must not wait for the network.
    if((check || checksItself()) && byId('settingsTabMods').offsetParent) checkForUpdates()
}

/** Which installed mods have a newer version, and the Fabric Loader one of them waits for. */
async function findUpdates(ctx, installed){
    const { items, current } = await identify(installed)
    const released = items.filter(i => i.current?.version_type === 'release').map(i => i.sha1)
    const other = items.filter(i => i.current && i.current.version_type !== 'release').map(i => i.sha1)
    const releases = await modrinth.latestByHash(released, ctx.loaders, ctx.gameVersion, ['release'])
    const latest = await modrinth.latestByHash(other, ctx.loaders, ctx.gameVersion)
    // Only Fabric can load a pack mod from somewhere else.
    const updates = new Map(ModStore.planUpdates(items, { current, releases, latest })
        .filter(u => u.item.kind === 'added' || ctx.loader === 'fabric')
        .map(u => [u.item.key, u.version]))
    const checked = items.map(item => ({ ...item, cached: modCache.lookup(item.cacheId), update: updates.get(item.key) }))
    const held = ModStore.heldUpdates(ctx.instanceDir, checked, ctx.environment)
    // Fabric is only asked when something waits for a newer loader.
    const latestLoader = !ctx.serv.rawServer.custom && [...held.values()].some(h => h.loader)
        ? await loaderClient('fabric').latest(ctx.gameVersion).catch(err => void loggerMods.warn('Could not ask Fabric.', err))
        : null
    return { items: checked.map(item => ({ ...item, held: held.get(item.key) })), latestLoader }
}

/* The badge on the settings button */

let badge = { updates: 0, loader: null }
let badgeFor = null
let badgeCheck = 0

const badgeKey = serv => `${serv.rawServer.id} ${serv.rawServer.version}`

function drawSettingsBadge(){
    const lines = [
        badge.updates > 0 && modText('badgeUpdates', { count: badge.updates }),
        badge.loader && modText('badgeLoader', { version: badge.loader })
    ].filter(Boolean)
    byId('settingsButtonAlert').hidden = lines.length === 0
    byId('settingsTooltipUpdates').textContent = lines.join('\n')
    byId('settingsNavMods').toggleAttribute('data-update', lines.length > 0)
    byId('settingsMediaButton').setAttribute('aria-label', [Lang.queryEJS('landing.settings'), ...lines].join('. '))
}

function showBadge(ctx, items, latestLoader){
    badge = {
        updates: items.filter(offered).length,
        loader: latestLoader && FabricLoader.newer(latestLoader, ctx.environment.fabricloader) ? latestLoader : null
    }
    drawSettingsBadge()
}

/** Asked when the launcher opens and the version changes, so nobody has to open the settings to find out. */
async function checkForBadge(serv){
    // Every launch refreshes the distribution and lands here again.
    const key = serv && checksItself() ? badgeKey(serv) : null
    if(key === badgeFor) return
    badgeFor = key
    const check = ++badgeCheck
    badge = { updates: 0, loader: null }
    drawSettingsBadge()
    if(!key) return
    try {
        const ctx = modContext(serv)
        ModStore.prune(ctx.instanceDir, serv.modules)
        const { items, latestLoader } = await findUpdates(ctx, readInventory(ctx))
        if(check === badgeCheck) showBadge(ctx, items, latestLoader)
    } catch(err) {
        // Ask again the next time round.
        if(check === badgeCheck) badgeFor = null
        loggerMods.warn('Could not check for mod updates.', err)
    }
}

async function checkForUpdates(){
    const { ctx, generation } = modView
    modView.checking = true
    renderInstalled()
    let pictures = []
    try {
        const { items, latestLoader } = await findUpdates(ctx, modView.items)
        const projects = new Map((await modrinth.projects([...new Set(items.map(projectOf).filter(Boolean))])).map(p => [p.id, p]))
        if(generation !== modView.generation) return
        pictures = items.filter(i => i.cacheId && projects.has(projectOf(i))).map(i => {
            const project = projects.get(projectOf(i))
            return { id: i.cacheId, title: project.title, iconUrl: project.icon_url }
        })
        modView.items = items
        modView.online = true
        modView.latestLoader = latestLoader
        // What the tab found is newer than anything still being asked for the badge.
        badgeCheck++
        badgeFor = badgeKey(ctx.serv)
        showBadge(ctx, items, latestLoader)
    } catch(err) {
        if(generation !== modView.generation) return
        loggerMods.warn('Update check failed.', err)
        modView.online = false
        modView.error = err
    }
    modView.checking = false
    // Pictures still on their way keep their placeholder.
    modView.waiting = new Set(pictures.filter(p => !modCache.lookup(p.id)).map(p => p.id))
    renderInstalled()

    // The update labels are up already; each picture follows once it is saved.
    if(!pictures.length) return
    try {
        await modCache.remember(modrinth, pictures, id => {
            if(generation === modView.generation) showPicture(id)
        })
    } catch(err) {
        loggerMods.warn('Could not save mod icons.', err)
    }
}

function showPicture(id){
    modView.waiting.delete(id)
    const cached = modCache.lookup(id)
    modView.items = modView.items.map(item => item.cacheId === id ? { ...item, cached } : item)
    for(const item of modView.items.filter(i => i.cacheId === id)){
        const row = installedRowFor(item.key)
        if(!row) continue
        // A mod you added gets its proper name along with its picture.
        row.querySelector('.modIcon').replaceWith(modIcon(cached.icon, rowName(item)))
        row.querySelector('.modName').textContent = rowName(item)
        row.querySelector('input').ariaLabel = rowName(item)
        row.dataset.search = searchText(item)
    }
}

// Search results come straight from Modrinth, installed mods from the cache on disk.
function modIcon(url, name, loading = false){
    const letter = () => el('span', { className: 'modIcon', textContent: name.charAt(0).toUpperCase(), ariaHidden: 'true' })
    if(url?.startsWith('file:')) return el('img', { className: 'modIcon', src: url, alt: '' })
    // A resource pack's own pack.png, usually pixel art.
    if(url?.startsWith('data:image/png;')) return el('img', { className: 'modIcon modPixel', src: url, alt: '' })
    if(url?.startsWith('https://cdn.modrinth.com/')){
        const img = el('img', { className: 'modIcon modLoading', alt: '', loading: 'lazy' })
        img.onload = () => img.classList.remove('modLoading')
        img.onerror = () => img.replaceWith(letter())
        img.src = url
        return img
    }
    return loading ? el('span', { className: 'modIcon modLoading', ariaHidden: 'true' }) : letter()
}

/** Stand-ins shaped like a search result while it is on its way. */
function skeletonRows(count){
    return Array.from({ length: count }, () => el('div', { className: 'modRow modSkeleton', ariaHidden: 'true' },
        el('span', { className: 'modIcon modLoading' }),
        el('div', { className: 'modMain' },
            el('span', { className: 'modLine modLoading' }),
            el('span', { className: 'modLine modLoading' }),
            el('span', { className: 'modLine modLoading' }))))
}

function modButton(label, onclick){
    return el('button', { className: 'modBtn', textContent: label, onclick })
}

/** What a row says in place of its buttons while an update runs. */
function stepLabel(step){
    return el('span', { className: `modStep${step === 'downloading' ? ' modLoading' : ''}`, textContent: modText(`step_${step}`) })
}

// A newer version that is known not to fit is told about, not offered.
const offered = item => Boolean(item.update) && !item.held

const rowName = item => item.kind === 'pack' ? item.name : item.cached?.title ?? item.name
const searchText = item => `${rowName(item)} ${item.name}`.toLowerCase()
// Switching a mod you added renames its file, the row stays the same one.
const rowKey = key => key.replace(/\.disabled$/, '')
const rowIn = (pane, key) => [...byId(pane).querySelectorAll('.modRow')].find(row => row.dataset.key === key)
const installedRowFor = key => rowIn('modInstalledPane', rowKey(key))

// Redrawing replaces the rows, so the keyboard is put back where it was.
function keepFocus(pane, draw){
    const row = document.activeElement?.closest(`#${pane} .modRow`)
    const at = row && [...row.querySelectorAll('input, button')].indexOf(document.activeElement)
    draw()
    if(row){
        const controls = rowIn(pane, row.dataset.key)?.querySelectorAll('input, button')
        ;(controls?.[at] ?? controls?.[controls.length - 1])?.focus({ preventScroll: true })
    }
}

function installedRow(item){
    const name = rowName(item)
    const loading = !item.cached && ((modView.checking && Boolean(item.project || item.exists)) || Boolean(modView.waiting?.has(item.cacheId)))
    const version = item.current?.version_number ?? item.version ?? ''
    const source = item.kind === 'pack' ? modText(item.updated ? 'sourceUpdated' : 'sourcePack') : modText('sourceAdded')

    const toggle = el('input', { type: 'checkbox', checked: item.enabled, disabled: item.required, ariaLabel: name })
    toggle.onchange = () => {
        const on = toggle.checked
        runModTask(ctx => setModEnabled(ctx, item, on))
    }
    const switchLabel = el('label', { className: 'toggleSwitch' }, toggle, el('span', { className: 'toggleSwitchSlider' }))
    if(item.required) switchLabel.setAttribute('reqmod', '')

    const step = rowSteps.get(item.path)
    // A file Modrinth knows can be swapped for any of its versions. Only Fabric loads a pack mod from elsewhere.
    const choosable = !step && item.current && (item.kind === 'added' || modView.ctx.loader === 'fabric')
    const buttons = step ? [stepLabel(step)] : [
        offered(item) && modButton(modText('update'), () => updateMods([item.key])),
        item.updated && modButton(modText('revert'), () => runModTask(ctx => ModStore.revert(ctx.instanceDir, [item.key]))),
        item.kind === 'added' && modButton(Lang.queryJS('settings.remove'), () => runModTask(ctx => removeMod(ctx, item)))
    ]
    const row = el('div', { className: 'modRow' },
        modIcon(item.cached?.icon, name, loading),
        el('div', { className: 'modMain' },
            el('span', { className: 'modName', textContent: name }),
            el('span', { className: 'modSub' },
                choosable ? versionButton(version, button => chooseModVersion(item, button)) : version,
                offered(item) && el('span', { className: 'modNewer', textContent: ` → ${item.update.version_number}` }),
                version && ' · ',
                // The reason is long, it shows on hover.
                item.held ? el('span', { title: item.held.reason, textContent: modText('heldNote', { version: item.update.version_number }) }) : source)),
        ...buttons.filter(Boolean),
        switchLabel)
    if(step) row.dataset.step = step
    row.dataset.key = rowKey(item.key)
    row.dataset.search = searchText(item)
    row.toggleAttribute('enabled', item.enabled)
    return row
}

async function removeMod(ctx, item){
    if(!await DropinModUtil.deleteDropinMod(ctx.modsDir, item.key)){
        modDialog(modText('errorTitle'), Lang.queryJS('settings.deleteMod'), [[item.name, '']])
    }
}

function renderInstalled(){
    const { items, online, checking } = modView
    const groups = [
        ['settingsReqModsContent', items.filter(i => i.kind === 'pack' && i.required)],
        ['settingsOptModsContent', items.filter(i => i.kind === 'pack' && !i.required)],
        ['settingsDropinModsContent', items.filter(i => i.kind === 'added')]
    ]
    keepFocus('modInstalledPane', () => {
        for(const [id, list] of groups){
            byId(id).replaceChildren(...list.map(installedRow))
        }
    })
    byId('modInstalledCount').textContent = `(${items.length})`
    byId('modInstalledSearch').placeholder = modText('searchInstalled')

    const updates = items.filter(offered).length
    const held = items.filter(i => i.held).length
    byId('modUpdateAll').hidden = updates === 0
    byId('modUpdateAll').textContent = modText('updateAll', { count: updates })
    byId('modRevertAll').hidden = !items.some(i => i.updated)

    // Without the pack's files nothing can be compared, let alone called up to date.
    const notStarted = items.some(i => i.kind === 'pack' && !i.exists)
    byId('modStartNote').querySelector('span').textContent = modText('notDownloaded')
    drawStartNote('mod', modView.ctx.serv.rawServer.id, notStarted)
    drawLoaderNote()

    let status = ''
    if(updateLine) status = updateLine
    else if(checking) status = modText('checking')
    else if(online === false) status = errorText(modView.error)
    else if(online && updates) status = modText('updatesFound', { count: updates })
    else if(online && held) status = modText('heldBack', { count: held })
    else if(online && !notStarted) status = modText('upToDate')
    byId('modInstalledStatus').textContent = status
    showModProgress()
    filterInstalled()
}

function showModProgress(){
    byId('modProgress').hidden = !(modBusy || modView.checking)
}

function filterInstalled(){
    const query = byId('modInstalledSearch').value.trim().toLowerCase()
    for(const id of ['settingsReqModsContent', 'settingsOptModsContent', 'settingsDropinModsContent']){
        let shown = 0
        for(const row of byId(id).children){
            row.hidden = !row.dataset.search.includes(query)
            if(!row.hidden) shown++
        }
        // The group with the add button stays, so a mod can still be added.
        if(id !== 'settingsDropinModsContent') byId(id).parentElement.hidden = shown === 0
    }
}

/**
 * Run something that changes files, one at a time, then redraw. The task is given the
 * version that was on screen when it was asked for, it may start much later.
 */
async function runModTask(task){
    if(modBusy) return
    const { ctx } = modView
    modBusy = true
    byId('settingsModsContainer').setAttribute('busy', '')
    showModProgress()
    try {
        await changeMods(() => refuseWhileRunning(ctx) || task(ctx))
    } catch(err) {
        modError(err)
    } finally {
        modBusy = false
        byId('settingsModsContainer').removeAttribute('busy')
        showModProgress()
        // Once the player has asked, the answer is kept right after each change.
        await refreshModsTab(modView.online)
    }
}

/* The Fabric Loader */

/**
 * Offers a newer loader when mods wait for one, and the way back once it is in use. The
 * player's own version has a loader to choose instead.
 */
function drawLoaderNote(){
    const { ctx, latestLoader } = modView
    const { custom, loader, loaderVersion } = ctx.serv.rawServer
    const chooses = Boolean(custom) && loader !== 'vanilla'
    const current = ctx.environment.fabricloader
    const offer = latestLoader && FabricLoader.newer(latestLoader, current)
    const using = !chooses && current !== ctx.packLoader
    const note = byId('modLoaderNote')
    // Naming the loader of the player's own version warns about nothing.
    note.classList.toggle('modPlain', chooses)
    note.hidden = !chooses && !offer && !using
    if(note.hidden) return
    note.querySelector('span').textContent = chooses
        // Fabric and Quilt call theirs a loader, NeoForge and Forge do not.
        ? modText('loaderChosen', { loader: CustomVersions.LOADERS[loader] + (CustomVersions.usesInstaller(loader) ? '' : ' Loader'), version: loaderVersion })
        : offer
            ? modText('loaderOld', { current, latest: latestLoader })
            : modText('loaderNewer', { current, pack: ctx.packLoader })
    // Both at once when a newer one is offered over an installed one: a mod may refuse the newest.
    const set = (id, shown, label, task) => {
        const button = byId(id)
        button.hidden = !shown
        button.textContent = modText(label)
        button.disabled = modBusy
        button.onclick = () => {
            button.disabled = true
            runModTask(task)
        }
    }
    set('modLoaderUpdate', offer, 'loaderUpdate', () => updateLoader(ctx, latestLoader))
    set('modLoaderRevert', using, 'loaderRevert', () => FabricLoader.revert(ctx.instanceDir))
    if(chooses && loader === 'forge'){
        // Forge's installer is the player's to fetch, so the version comes from the file they pick.
        set('modLoaderUpdate', true, 'chooseInstaller')
        byId('modLoaderUpdate').onclick = () => byId('modForgeInstaller').click()
        set('modLoaderRevert', true, 'forgePage')
        byId('modLoaderRevert').onclick = () => shell.openExternal(forgePage(ctx.gameVersion))
    } else if(chooses){
        set('modLoaderUpdate', true, 'loaderChange')
        byId('modLoaderUpdate').onclick = e => chooseLoaderVersion(e.currentTarget)
    }
}

function changeLoaderVersion(id, version){
    ConfigManager.setCustomLoaderVersion(id, version)
    // The version's description names its loader.
    return applyCustomVersions().then(loadSelectedServerOnModsTab)
}

byId('modForgeInstaller').onchange = e => {
    const [chosen] = e.target.files
    const file = chosen && require('electron').webUtils.getPathForFile(chosen)
    // Or picking the same file again would say nothing.
    e.target.value = ''
    if(!file) return
    runModTask(async ctx => {
        try {
            const version = await loaderClient('forge').importInstaller({ file, commonDir: ConfigManager.getCommonDirectory(), gameVersion: ctx.gameVersion })
            await changeLoaderVersion(ctx.serv.rawServer.id, version)
        } catch(err) {
            const known = installerError(err)
            if(!known) throw err
            modDialog(modText('errorTitle'), known)
        }
    })
}

async function chooseLoaderVersion(button){
    const { ctx } = modView
    const { id, name, loader, loaderVersion } = ctx.serv.rawServer
    const version = await pickFrom(button, name, 'versionUse', async () => {
        const builds = await loaderClient(loader).versions(ctx.gameVersion)
        const newest = builds.find(b => b.stable)?.version
        return {
            choices: builds.map(b => ({
                value: b.version,
                label: b.version,
                detail: [b.version === newest && modText('newestStable'), b.version === loaderVersion && modText('installed')].filter(Boolean).join(' · ')
            })),
            chosen: loaderVersion,
            none: modText('errorOther')
        }
    })
    if(!version || version === loaderVersion) return
    runModTask(async () => {
        // NeoForge's installer runs at the next start, with the version's Java.
        if(!CustomVersions.usesInstaller(loader) && !await updateLoader(ctx, version)) return
        await changeLoaderVersion(id, version)
    })
}

/** @returns {Promise<true|void>} True once the loader is installed, nothing when a mod refuses it. */
async function updateLoader(ctx, version){
    // A mod may refuse a newer loader too, so ask them all before anything changes.
    const metas = (await withMetadata(readInventory(ctx))).filter(i => i.enabled && !i.unused && i.meta).map(i => i.meta)
    const environment = ctx.loader === 'fabric' ? { ...ctx.environment, fabricloader: version } : ctx.environment
    const known = new Set(ModCompat.findProblems(metas, ctx.environment).map(p => p.key))
    const clashes = ModCompat.findProblems(metas, environment).filter(p => !known.has(p.key))
    if(clashes.length){
        const names = modNames(metas.map(meta => ({ meta })))
        return modDialog(modText('blockedTitle'), modText('blockedDesc'), clashes.map(p => [p.mod.name, reasonText(p, names)]))
    }
    byId('modInstalledStatus').textContent = updateLine = modText('loaderDownloading', { loader: CustomVersions.LOADERS[ctx.loader], version })
    try {
        await loaderClient(ctx.loader).install({ instanceDir: ctx.instanceDir, libraryDir: ctx.libraryDir, gameVersion: ctx.gameVersion, version })
    } finally {
        updateLine = ''
    }
    return true
}

/* Choosing a version */

const hasFile = (version, sha1) => version.files.some(f => f.hashes.sha1 === sha1)

function versionButton(text, choose){
    return el('button', { type: 'button', className: 'modVersion', title: modText('versionTitle'),
        ariaLabel: `${modText('versionTitle')}: ${text}`, textContent: `${text} \u25be`, onclick: e => choose(e.currentTarget) })
}

let picking = false

/**
 * A dialog with one choice from a list that has to be fetched first.
 *
 * @param {HTMLElement} button What was pressed, it shimmers while the list is on its way.
 * @param {string} action The mods language key of the confirm button.
 * @param {() => Promise<{choices: Object[], chosen: string, none: string}>} load none is said when the list is empty.
 * @returns {Promise<string|null>} The value of the picked choice.
 */
async function pickFrom(button, name, action, load){
    if(picking || modBusy || packBusy) return null
    picking = true
    button.classList.add('modLoading')
    // The list can be slow. It is dropped if the player has moved on by the time it arrives.
    const place = () => `${getCurrentView() === VIEWS.settings} ${selectedSettingsTab} ${ConfigManager.getSelectedServer()}`
    const asked = place()
    const movedOn = () => place() !== asked || isOverlayVisible() || modBusy || packBusy
    try {
        const { choices, chosen, none } = await load()
        if(movedOn()) return null
        if(!choices.length){
            modDialog(modText('errorTitle'), none)
            return null
        }
        return await new Promise(resolve => {
            setOverlayContent(modText('versionTitle'), '', modText(action), modText('cancel'))
            byId('overlayDesc').textContent = name
            setOverlayExtras({ choices, chosen })
            const answer = value => {
                setOverlayReplacedHandler(null)
                toggleOverlay(false)
                resolve(value)
            }
            setOverlayReplacedHandler(() => resolve(null))
            setOverlayHandler(() => answer(overlayChoice()))
            setDismissHandler(() => answer(null))
            toggleOverlay(true, true)
            document.querySelector('#overlayChoices input:checked')?.closest('label').scrollIntoView({ block: 'center' })
        })
    } catch(err) {
        if(movedOn()) loggerMods.warn('Could not list versions.', err)
        else modError(err)
        return null
    } finally {
        picking = false
        button.classList.remove('modLoading')
    }
}

/**
 * The versions of a project that run here, newest first, in a dialog.
 *
 * @param {HTMLElement} button What was pressed.
 * @param {Object} of installed is the id of the version in use, shipped the paths of the pack's own files.
 *   here are versions already on disk. Modrinth may not mark them for this game version, they are listed anyway.
 * @returns {Promise<Object|null>} The picked version.
 */
async function pickVersion(button, { name, project, loader, gameVersion, installed = null, shipped = [], here = [] }){
    let versions = []
    const id = await pickFrom(button, name, installed ? 'versionUse' : 'install', async () => {
        const listed = await modrinth.projectVersions(project, loader, gameVersion)
        // Hashed here: whatever is awaited before the place is noted goes unnoticed.
        const shas = await Promise.all(shipped.filter(f => fs.existsSync(f)).map(sha1Of))
        versions = [...new Map([...listed, ...here].map(v => [v.id, v])).values()]
            .sort((a, b) => b.date_published.localeCompare(a.date_published))
        const choices = versions.map(v => ({
            value: v.id,
            label: v.version_number,
            detail: [
                modText(`type_${v.version_type}`),
                new Date(v.date_published).toLocaleDateString(ConfigManager.getLanguage().replace('_', '-')),
                v.id === installed && modText('installed'),
                shas.some(sha1 => hasFile(v, sha1)) && modText('sourcePack')
            ].filter(Boolean).join(' · ')
        }))
        return { choices, chosen: installed ?? Modrinth.preferredVersion(versions)?.id, none: modText('noVersion') }
    })
    return versions.find(v => v.id === id) ?? null
}

async function chooseModVersion(item, button){
    const { ctx } = modView
    const version = await pickVersion(button, { name: rowName(item), project: item.current.project_id,
        loader: ctx.loaders, gameVersion: ctx.gameVersion, installed: item.current.id, shipped: item.kind === 'pack' ? [item.packPath] : [], here: [item.current] })
    if(!version || version.id === item.current.id) return
    const packSha = item.kind === 'pack' && fs.existsSync(item.packPath) ? await sha1Of(item.packPath) : null
    runModTask(async () => {
        rowSteps.set(item.path, 'downloading')
        renderInstalled()
        try {
            const { items } = await identify(await withMetadata(readInventory(ctx)))
            const now = items.find(i => i.key === item.key)
            if(now) await putIn(ctx, items, { version, item: now, name: rowName(item), picked: true, packOwn: hasFile(version, packSha) })
        } finally {
            rowSteps.clear()
        }
    })
}

/** Asks whether a picked version that clashes goes in all the same. */
function askAnyway(rows){
    return new Promise(resolve => {
        setOverlayContent(modText('anywayTitle'), modText('anywayDesc'), modText('anyway'), modText('cancel'))
        setOverlayExtras({ tone: 'warning', items: rows })
        const answer = yes => {
            setOverlayReplacedHandler(null)
            toggleOverlay(false)
            resolve(yes)
        }
        setOverlayReplacedHandler(() => resolve(false))
        setOverlayHandler(() => answer(true))
        setDismissHandler(() => answer(false))
        toggleOverlay(true, true)
    })
}

/**
 * Download a version with what it newly needs, check it and put it in place of item, or
 * beside the rest. One the player picked may go in against the check, Play asks again.
 *
 * @returns {Promise<boolean>} Whether it went in.
 */
async function putIn(ctx, items, { version, item = null, name, picked, packOwn = false }){
    const plan = await ModStore.resolveInstall(modrinth, version, { loader: ctx.loaders, gameVersion: ctx.gameVersion, installed: installedProjects(items) })
    if(plan.error) return void modDialog(modText('blockedTitle'), modText('blockedDesc'), [[name, await dependencyText(plan)]])
    // A jar may accept an older mod than the one it was made for, Modrinth knows which.
    const builtFor = picked ? await ModStore.builtFor(modrinth, version, items.filter(i => i !== item && i.current)) : undefined
    const entries = item
        ? ModStore.updateEntries([{ item, versions: plan.versions, builtFor }])
        : plan.versions.map(v => ({ version: v, builtFor: v === version ? builtFor : undefined }))

    const staged = await ModStore.stage(modrinth, ctx.instanceDir, entries)
    for(const entry of staged) entry.meta = await stagedMeta(ctx, entry.path)
    const { blocked } = ModStore.checkStaged(items.filter(i => !i.unused), staged, ctx.environment)
    if(blocked.length){
        const names = modNames(items)
        const rows = blocked.map(({ entry, problem }) => [entry.item ? name : entry.meta?.name ?? name,
            reasonText(problem.kind === 'waits' ? { ...problem, kind: 'madeFor' } : problem, names)])
        if(!picked || !await askAnyway(rows)){
            await ModStore.discard(ctx.instanceDir)
            if(!picked) modDialog(modText('blockedTitle'), modText('blockedDesc'), rows.slice(0, 1))
            return false
        }
    }
    // The pack's own version is a way back to the pack's file, not a copy of it.
    await ModStore.commit(ctx.instanceDir, staged, { modsDir: ctx.modsDir, trash: trashFile, toPack: packOwn ? item.key : undefined })
    return true
}

/**
 * Update the given mods as one set: what they newly need comes along, and
 * anything that would clash is left alone.
 */
function updateMods(keys){
    // Read once: switching versions meanwhile must not swap the list underneath.
    const { items: listed } = modView
    return runModTask(async ctx => {
        const chosen = listed.filter(i => keys.includes(i.key) && offered(i))
        // Only a try with everything on offer tells what cannot fit: one left out might have helped.
        const everything = listed.filter(offered).every(i => keys.includes(i.key))
        const installed = installedProjects(listed)
        const step = (item, value) => {
            rowSteps.set(item.path, value)
            // Another version on screen can have a row with the same key.
            if(modView.ctx.instanceDir !== ctx.instanceDir) return
            const old = installedRowFor(item.key)
            if(!old) return
            const row = installedRow(item)
            // A row the search box filtered out stays out.
            row.hidden = old.hidden
            keepFocus('modInstalledPane', () => old.replaceWith(row))
        }
        const say = (key, values) => byId('modInstalledStatus').textContent = updateLine = modText(key, values)
        try {
            chosen.forEach(item => step(item, 'waiting'))
            const fetch = await ModStore.stager(modrinth, ctx.instanceDir)
            const items = await withMetadata(listed)

            /** A version of one mod with what it newly needs, downloaded and read. */
            const prepare = async (item, version) => {
                const name = rowName(item)
                if(version === item.update) say('downloading', { n: chosen.indexOf(item) + 1, total: chosen.length, name })
                else say('olderTry', { name, version: version.version_number })
                const plan = await ModStore.resolveInstall(modrinth, version, { loader: ctx.loaders, gameVersion: ctx.gameVersion, installed })
                if(plan.error) return { error: await dependencyText(plan) }
                const builtFor = await ModStore.builtFor(modrinth, version, chosen)
                step(item, 'downloading')
                const files = []
                for(const needed of plan.versions){
                    const file = await fetch(needed)
                    files.push({ version: needed, path: file, meta: await stagedMeta(ctx, file) })
                }
                step(item, 'ready')
                return { files, builtFor }
            }
            const older = async (item, newest) => ModStore.olderVersions(
                await modrinth.projectVersions(item.current.project_id, ctx.loaders, ctx.gameVersion), item.current, newest)

            const result = await ModStore.fitUpdates(items.filter(i => !i.unused), chosen.map(item => ({ item, version: item.update })),
                ctx.environment, { prepare, older })
            say('installing')
            const names = modNames(items)
            const why = problem => typeof problem === 'string' ? problem : reasonText(problem, names)
            const left = [
                ...result.blocked.map(b => ({ ...b, row: why(b.problem) })),
                ...result.partial.map(p => ({ ...p, row: modText('partial', { version: p.version.version_number, newest: p.item.update.version_number, reason: why(p.problem) }) }))
            ]
            await ModStore.commit(ctx.instanceDir, result.ok, { modsDir: ctx.modsDir, trash: trashFile })
            if(everything){
                const added = result.ok.filter(e => !e.item).map(e => ({ current: e.version, enabled: true }))
                ModStore.hold(ctx.instanceDir, [...listed, ...added], ctx.environment, Object.fromEntries(left
                    .filter(l => l.item.current)
                    .map(l => [l.item.current.project_id, {
                        newest: l.item.update.id, at: (l.version ?? l.item.current).id, reason: why(l.problem),
                        loader: l.problem.target === 'fabricloader'
                    }])))
            }
            if(left.length) {
                // Something having been updated changes what there is to say.
                const kind = result.ok.length ? 'partial' : 'blocked'
                modDialog(modText(`${kind}Title`), modText(`${kind}Desc`), left.map(l => [l.item.name, l.row]))
            }
        } finally {
            rowSteps.clear()
            updateLine = ''
        }
    })
}

/* Taking mods along into another version */

function enabledMods(serv){
    if(CustomVersions.loaderOf(serv) === 'vanilla') return []
    return readInventory(modContext(serv)).filter(i => i.enabled && i.exists && !i.unused)
}

/** What a copy between two versions takes along. Mods only run under their own loader. */
function modsToBring(from, to){
    if(!from || CustomVersions.loaderOf(from) !== CustomVersions.loaderOf(to)) return []
    // A version of the distribution comes with its own mods, only the player's are missing there.
    return enabledMods(from).filter(i => i.kind === 'added' || to.rawServer.custom)
}

/**
 * Put mods of one version into another. For another Minecraft they arrive in builds made for
 * it, with what those need. The version they come from is only read.
 *
 * @param {Object[]} mods From modsToBring.
 * @param {(text: string) => void} say Told how far it is.
 * @returns {Promise<[string, string][]>} The mods left behind, each with the reason.
 */
async function bringMods(mods, from, to, say){
    const ctx = modContext(to)
    const nameOf = item => rowName({ ...item, cached: modCache.lookup(item.cacheId) })
    const put = staged => ModStore.commit(ctx.instanceDir, staged.map(({ version, path }) => ({ version, path })), { modsDir: ctx.modsDir, trash: trashFile })
    try {
        if(from.rawServer.minecraftVersion === ctx.gameVersion){
            await put(await ModStore.stage(modrinth, ctx.instanceDir, mods.map(item => ({ version: ModStore.asFile(item) }))))
            return []
        }
        const here = (await identify(await withMetadata(readInventory(ctx)))).items
        const { items, current } = await identify(await withMetadata(mods))
        const known = items.filter(i => i.current).map(i => i.sha1)
        const [releases, latest] = await Promise.all([['release'], undefined].map(types => modrinth.latestByHash(known, ctx.loaders, ctx.gameVersion, types)))
        // Only a Fabric jar says which Minecraft it accepts, so only that can be checked below.
        const near = ctx.loaders.includes('fabric') ? ModStore.beforeHotfix(ctx.gameVersion) : []
        const nearly = near.length ? await modrinth.latestByHash(known.filter(sha1 => !latest[sha1]), ctx.loaders, near) : {}
        const { moves, dropped } = ModStore.planMove(items, { current, releases, latest: { ...nearly, ...latest } }, {
            taken: new Set(here.map(i => projectOf(i) ?? i.sha1)),
            runsHere: ({ meta }) => {
                const wants = meta?.depends.minecraft
                // Any version is what an author writes who never thought about it.
                return Boolean(wants) && wants !== '*' && ModCompat.matches(ctx.gameVersion, wants) === true
            }
        })

        // Both versions can hold a file of the same name.
        const updates = moves.map(({ item, version }) => ({ item: { ...item, key: `from ${item.key}` }, version }))
        const installed = installedProjects([...here, ...updates.map(u => u.item)])
        const fetch = await ModStore.stager(modrinth, ctx.instanceDir)
        const prepare = async (item, version) => {
            say(modText('downloading', { n: updates.findIndex(u => u.item === item) + 1, total: updates.length, name: nameOf(item) }))
            const plan = await ModStore.resolveInstall(modrinth, version, { loader: ctx.loaders, gameVersion: ctx.gameVersion, installed })
            if(plan.error) return { error: await dependencyText(plan) }
            const files = []
            for(const needed of plan.versions){
                const file = await fetch(needed)
                files.push({ version: needed, path: file, meta: await stagedMeta(ctx, file) })
            }
            return { files, builtFor: await ModStore.builtFor(modrinth, version, updates.map(u => u.item)) }
        }
        // The build in use says nothing about which ones are too old for another Minecraft.
        const older = async (item, newest) => item.current
            ? ModStore.olderVersions(await modrinth.projectVersions(item.current.project_id, ctx.loaders, ctx.gameVersion), { ...newest, date_published: '' }, newest)
            : []
        const { ok, blocked } = await ModStore.fitUpdates(here.filter(i => !i.unused), updates, ctx.environment, { prepare, older })
        say(modText('installing'))
        await put(ok)

        const names = modNames(items)
        return [
            ...dropped.map(({ item, known }) => [nameOf(item), modText(known ? 'noBuild' : 'notKnown', { version: ctx.gameVersion })]),
            ...blocked.map(({ item, problem }) => [nameOf(item), typeof problem === 'string' ? problem : reasonText(problem, names)])
        ]
    } finally {
        await ModStore.discard(ctx.instanceDir)
    }
}

async function dependencyText({ error, project }){
    const [info] = await modrinth.projects([project]).catch(() => [])
    return modText(`dependency_${error}`, { name: info?.title ?? project })
}

/* Browse Modrinth */

/**
 * One Modrinth search: the box, the sort and the results. The Mods and Packs tabs
 * and the version select each have one, told apart by the prefix of their element ids.
 *
 * @param {string} prefix
 * @param {Object} tab
 * @param {() => {type: string, loader: string, gameVersion: string, showing: string, empty: string}} tab.query Without a loader or a game version any will do.
 * @param {() => Promise<() => void>} tab.identify Finds out what the installed files are, returns how to keep it.
 * @param {() => Map} tab.installed Installed projects by Modrinth id.
 * @param {(hit: object) => void} tab.install Puts in the newest version.
 * @param {(hit: object, button: HTMLElement) => void} [tab.choose] Asks which version, then puts it in.
 */
function createBrowser(prefix, tab){
    const part = name => byId(`${prefix}${name}`)
    let browse = { offset: 0, hits: [], total: 0, generation: 0, loaded: false }

    async function search(more = false){
        const generation = ++browse.generation
        const offset = more ? browse.offset + MOD_PAGE : 0
        const status = part('BrowseStatus')
        const results = part('BrowseResults')
        status.textContent = modText('searching')
        part('BrowseMore').hidden = true
        if(more) results.append(...skeletonRows(3))
        else results.replaceChildren(...skeletonRows(6))
        try {
            const { type, loader, gameVersion } = tab.query()
            const result = await modrinth.search({
                query: part('BrowseSearch').value.trim(),
                sort: part('SortSelected').dataset.sort,
                type, loader, gameVersion, offset,
                limit: MOD_PAGE
            })
            // Marking what is installed needs to know what each file is.
            const keep = await tab.identify()
            if(generation !== browse.generation) return
            keep()
            browse = { offset, hits: more ? [...browse.hits, ...result.hits] : result.hits, total: result.total_hits, generation, loaded: true }
            render()
        } catch(err) {
            if(generation !== browse.generation) return
            loggerMods.warn('Search failed.', err)
            results.querySelectorAll('.modSkeleton').forEach(row => row.remove())
            part('BrowseMore').hidden = !more
            status.textContent = errorText(err)
        }
    }

    function render(){
        const { type, showing, empty } = tab.query()
        const installed = tab.installed()
        part('BrowseResults').replaceChildren(...browse.hits.map(hit => {
            const link = el('a', { href: `https://modrinth.com/${type}/${encodeURIComponent(hit.slug)}`, textContent: modText('view') })
            return el('div', { className: 'modRow' },
                modIcon(hit.icon_url, hit.title),
                el('div', { className: 'modMain' },
                    el('span', { className: 'modName', textContent: hit.title }),
                    el('span', { className: 'modSub', textContent: hit.description }),
                    el('span', { className: 'modSub' },
                        `${modText('downloads', { count: Intl.NumberFormat(undefined, { notation: 'compact' }).format(hit.downloads) })} · ${hit.license.replace(/^LicenseRef-(.*)$/, (_, name) => name.replaceAll('-', ' ') || 'Custom')} · `,
                        link)),
                ...installed.has(hit.project_id)
                    ? [el('span', { className: 'modDone', textContent: modText('installed') })]
                    : [tab.choose && modButton(modText('versions'), e => tab.choose(hit, e.currentTarget)), modButton(modText('install'), () => tab.install(hit))])
        }))
        part('BrowseStatus').textContent = browse.hits.length ? showing : empty
        part('BrowseMore').hidden = browse.hits.length >= browse.total
    }

    function renderSort(){
        const selected = part('SortSelected')
        selected.textContent = modText(`sort_${selected.dataset.sort}`)
        part('SortOptions').replaceChildren(...MOD_SORTS.map(sort => el('div', {
            textContent: modText(`sort_${sort}`),
            onclick: () => {
                selected.dataset.sort = sort
                renderSort()
                search()
            }
        })))
    }

    let timer
    part('BrowseSearch').oninput = () => {
        clearTimeout(timer)
        // One request per pause in typing, not one per letter.
        timer = setTimeout(() => {
            part('SortSelected').dataset.sort = part('BrowseSearch').value.trim() ? 'relevance' : 'downloads'
            renderSort()
            search()
        }, 400)
    }
    part('BrowseMore').onclick = () => search(true)
    clearOnEscape(part('BrowseSearch'))

    return {
        render,
        /** Forget the results, they belong to another version or kind. */
        reset(){
            browse = { offset: 0, hits: [], total: 0, generation: browse.generation + 1, loaded: false }
            part('BrowseResults').replaceChildren()
            part('BrowseMore').hidden = true
            if(!part('BrowsePane').hidden) search()
        },
        /** The pane came on screen. */
        open(){
            part('BrowseSearch').placeholder = modText('searchModrinth')
            renderSort()
            if(browse.loaded) render()
            else search()
        }
    }
}

const modBrowser = createBrowser('mod', {
    query: () => {
        const { loader, loaders, gameVersion } = modView.ctx
        return { type: 'mod', loader: loaders, gameVersion, empty: modText('noResults'),
            showing: modText('showing', { loader: CustomVersions.LOADERS[loader] ?? 'Forge', version: gameVersion }) }
    },
    identify: async () => {
        const { ctx } = modView
        const { items } = await identify(modView.items)
        return () => {
            if(modView.ctx !== ctx) return
            modView.items = modView.items.map(item => ({ ...item, current: items.find(i => i.key === item.key)?.current ?? item.current }))
        }
    },
    installed: () => installedProjects(modView.items),
    install: installMod,
    choose: async (hit, button) => {
        const { ctx } = modView
        // Said before the list, or the version would have to be picked twice.
        if(readInventory(ctx).some(i => !i.exists)) return offerDownload(ctx.serv.rawServer.id)
        const version = await pickVersion(button, { name: hit.title, project: hit.project_id, loader: ctx.loaders, gameVersion: ctx.gameVersion })
        if(version) installMod(hit, version)
    }
})

function installMod(hit, picked){
    return runModTask(async ctx => {
        // Without the pack's files there is no telling what is already there.
        if(readInventory(ctx).some(i => !i.exists)) return offerDownload(ctx.serv.rawServer.id)
        const { items } = await identify(await withMetadata(readInventory(ctx)))
        const version = picked ?? Modrinth.preferredVersion(await modrinth.projectVersions(hit.project_id, ctx.loaders, ctx.gameVersion))
        if(!version) return modDialog(modText('errorTitle'), modText('noVersion'))
        if(await putIn(ctx, items, { version, name: hit.title, picked: Boolean(picked) })) await refreshModsAfterInstall(ctx)
    })
}

// The new files have to be identified before the results can say they are installed.
async function refreshModsAfterInstall(ctx){
    const { items } = await identify(readInventory(ctx))
    if(modView.ctx !== ctx) return
    modView.items = items
    modBrowser.render()
}

/* Bindings */

function selectPane(prefix, name, browser){
    for(const pane of ['Installed', 'Browse']){
        byId(`${prefix}Tab${pane}`).setAttribute('aria-selected', String(pane === name))
        byId(`${prefix}${pane}Pane`).hidden = pane !== name
    }
    if(name === 'Browse') browser.open()
}

// Escape in a search box empties it, instead of leaving the settings.
function clearOnEscape(box){
    box.addEventListener('keydown', e => {
        if(e.key === 'Escape' && box.value){
            e.stopPropagation()
            box.value = ''
            box.oninput()
        }
    })
}

byId('modTabInstalled').onclick = () => selectPane('mod', 'Installed', modBrowser)
byId('modTabBrowse').onclick = async () => await askForModrinth() && selectPane('mod', 'Browse', modBrowser)
byId('modInstalledSearch').oninput = filterInstalled
clearOnEscape(byId('modInstalledSearch'))
byId('modUpdateAll').onclick = () => updateMods(modView.items.filter(offered).map(i => i.key))
byId('modRevertAll').onclick = () => {
    const keys = modView.items.filter(i => i.updated).map(i => i.key)
    runModTask(ctx => ModStore.revert(ctx.instanceDir, keys))
}

for(const button of document.querySelectorAll('.modrinthOff button')) button.onclick = askForModrinth
byId('modCheckNow').onclick = () => modBusy || modView.checking || checkForUpdates()
byId('settingsModUpdates').onchange = e => {
    ConfigManager.setCheckModUpdates(e.target.checked)
    ConfigManager.save()
    showModrinthState()
    refreshUpdates()
}
byId('settingsModrinth').onchange = async e => {
    if(!e.target.checked) return useModrinth(false)
    await askForModrinth()
    showModrinthState()
}
showModrinthState()

// Ask Modrinth again each time the tab comes on screen.
new IntersectionObserver(([entry]) => {
    if(entry.isIntersecting && modView.ctx) refreshModsTab()
}).observe(byId('settingsTabMods'))
