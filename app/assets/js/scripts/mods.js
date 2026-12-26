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
const nodeCrypto = require('crypto')

const loggerMods = LoggerUtil.getLogger('Mods')
const modrinth = Modrinth.createClient({
    userAgent: `PlayClan/PCLauncher/${remote.app.getVersion()} (github.com/PlayClan/PCLauncher)`
})

const modCache = ModCache.createCache(path.join(ConfigManager.getLauncherDirectory(), 'modrinth-cache'))

const MOD_SORTS = ['downloads', 'relevance', 'follows', 'updated', 'newest']
const MOD_PAGE = 20

// What the Mods tab currently shows. online is null until Modrinth has answered.
let modView = { ctx: null, items: [], online: null, generation: 0 }
let modBusy = false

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
    return {
        serv,
        instanceDir,
        gameVersion,
        modsDir: path.join(instanceDir, 'mods'),
        loader: fabric ? 'fabric' : 'forge',
        environment: { minecraft: gameVersion, ...(fabric && { fabricloader: fabric.mavenComponents.version }) }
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

    const pack = ModStore.flattenMods(ctx.serv.modules).map(mdl => {
        const key = mdl.getVersionlessMavenIdentifier()
        const file = overrides.get(key) ?? mdl.getPath()
        return {
            key,
            kind: 'pack',
            name: mdl.rawModule.name,
            version: mdl.mavenComponents.version,
            required: mdl.getRequired().value,
            enabled: enabled.has(key),
            md5: mdl.rawModule.artifact.MD5,
            path: file,
            packPath: mdl.getPath(),
            updated: overrides.has(key),
            exists: fs.existsSync(file)
        }
    })

    const added = DropinModUtil.scanForDropinMods(ctx.modsDir, ctx.gameVersion).map(dropin => ({
        key: dropin.fullName,
        kind: 'added',
        name: dropin.name.replace(/\.(jar|zip|litemod)$/, ''),
        required: false,
        enabled: !dropin.disabled,
        path: path.join(ctx.modsDir, dropin.fullName),
        exists: true,
        // Fabric only reads jars lying directly in the mods folder.
        unused: ctx.loader === 'fabric' && (dropin.ext !== 'jar' || dropin.fullName.includes(path.sep))
    }))

    return [...pack, ...added]
}

async function withMetadata(items){
    return Promise.all(items.map(async item => ({
        ...item,
        meta: item.exists ? await metaOf(item.path) : null,
        packMeta: item.updated && fs.existsSync(item.packPath) ? await metaOf(item.packPath) : null
    })))
}

/** Ask Modrinth what each installed file is. Adds sha1 and version to the items. */
async function identify(items){
    const hashed = await Promise.all(items.map(async item => ({ ...item, sha1: item.exists ? await sha1Of(item.path) : null })))
    const current = await modrinth.versionsByHash(hashed.map(i => i.sha1).filter(Boolean))
    return { items: hashed.map(item => ({ ...item, current: current[item.sha1] })), current }
}

function installedProjects(items){
    return new Map(items.filter(i => i.current).map(i => [i.current.project_id, { enabled: i.enabled }]))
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

function modError(err){
    loggerMods.warn(err)
    const known = { offline: 'errorOffline', ratelimit: 'errorBusy', gone: 'errorGone' }[err.code]
    setOverlayContent(modText('errorTitle'), modText(known ?? 'errorOther'), Lang.queryJS('settings.ok'))
    setOverlayExtras({ tone: 'error', detail: known ? '' : err.message })
    setOverlayHandler(null)
    toggleOverlay(true)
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
    if(missing.length === 0) return { versions: [], solved: new Set() }
    const versions = new Map(), solved = new Set()
    try {
        const known = await identify(items)
        for(const problem of missing){
            const owner = known.items.find(i => i.meta === problem.mod)
            if(!owner?.current) continue
            const plan = await ModStore.resolveInstall(modrinth, owner.current, {
                loader: ctx.loader, gameVersion: ctx.gameVersion, installed: installedProjects(known.items)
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
            tick.onchange = null
            toggleOverlay(false)
            resolve(choice)
        }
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

        for(const { type, item } of actions){
            if(type === 'revert') ModStore.revert(ctx.instanceDir, [item.key])
            else await setModEnabled(ctx, item, type === 'enable')
        }
        if(downloads.versions.length){
            try {
                const staged = await ModStore.stage(modrinth, ctx.instanceDir, downloads.versions.map(version => ({ version })))
                await ModStore.commit(ctx.instanceDir, staged, { modsDir: ctx.modsDir, trash: trashFile })
            } catch(err) {
                loggerMods.warn('Could not download a missing mod.', err)
            }
        }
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
async function refreshModsTab(){
    const ctx = await selectedModContext()
    const changed = modView.ctx?.serv.rawServer.id !== ctx.serv.rawServer.id
    if(!changed && modBusy) return
    const generation = modView.generation + 1
    ModStore.prune(ctx.instanceDir, ctx.serv.modules)
    const known = new Map(changed ? [] : modView.items.map(i => [i.path, i]))
    const items = readInventory(ctx).map(item => {
        const old = known.get(item.path)
        return { ...item, current: old?.current, update: old?.update, cached: modCache.lookup(item.path) }
    })
    modView = { ctx, items, online: changed ? null : modView.online, generation }
    renderInstalled()
    if(changed) resetBrowse()
    bindFolderDropButton(byId('settingsDropinFileSystemButton'), () => ctx.modsDir, async files => {
        DropinModUtil.addDropinMods(files, ctx.modsDir)
        await refreshModsTab()
    })
    // Not awaited, opening the settings must not wait for the network.
    if(byId('settingsTabMods').offsetParent) checkForUpdates()
}

async function checkForUpdates(){
    const { ctx, generation } = modView
    byId('modInstalledStatus').textContent = modText('checking')
    let pictures = []
    try {
        const { items, current } = await identify(modView.items)
        const released = items.filter(i => i.current?.version_type === 'release').map(i => i.sha1)
        const other = items.filter(i => i.current && i.current.version_type !== 'release').map(i => i.sha1)
        const releases = await modrinth.latestByHash(released, ctx.loader, ctx.gameVersion, ['release'])
        const latest = await modrinth.latestByHash(other, ctx.loader, ctx.gameVersion)
        const projects = new Map((await modrinth.projects([...new Set(items.map(i => i.current?.project_id).filter(Boolean))])).map(p => [p.id, p]))
        if(generation !== modView.generation) return
        // Only Fabric can load a pack mod from somewhere else.
        const updates = new Map(ModStore.planUpdates(items, { current, releases, latest })
            .filter(u => u.item.kind === 'added' || ctx.loader === 'fabric')
            .map(u => [u.item.key, u.version]))
        pictures = items.filter(i => projects.has(i.current?.project_id)).map(i => {
            const project = projects.get(i.current.project_id)
            return { file: i.path, title: project.title, iconUrl: project.icon_url }
        })
        modView.items = items.map(item => ({ ...item, cached: modCache.lookup(item.path), update: updates.get(item.key) }))
        modView.online = true
    } catch(err) {
        if(generation !== modView.generation) return
        loggerMods.warn('Update check failed.', err)
        modView.online = false
    }
    renderInstalled()

    // The update labels are up already; new pictures follow once they are saved.
    if(!pictures.length) return
    try {
        await modCache.remember(modrinth, pictures)
    } catch(err) {
        loggerMods.warn('Could not save mod icons.', err)
        return
    }
    if(generation !== modView.generation) return
    modView.items = modView.items.map(item => ({ ...item, cached: modCache.lookup(item.path) }))
    renderInstalled()
}

function modIcon(url, name){
    // Search results come straight from Modrinth, installed mods from the cache on disk.
    return url?.startsWith('https://cdn.modrinth.com/') || url?.startsWith('file:')
        ? el('img', { className: 'modIcon', src: url, alt: '', loading: 'lazy' })
        : el('span', { className: 'modIcon', textContent: name.charAt(0).toUpperCase(), ariaHidden: 'true' })
}

function modButton(label, onclick){
    return el('button', { className: 'modBtn', textContent: label, onclick })
}

function installedRow(item){
    const name = item.kind === 'pack' ? item.name : item.cached?.title ?? item.name
    const version = item.current?.version_number ?? item.version ?? ''
    const source = item.kind === 'pack' ? modText(item.updated ? 'sourceUpdated' : 'sourcePack') : modText('sourceAdded')

    const toggle = el('input', { type: 'checkbox', checked: item.enabled, disabled: item.required, ariaLabel: name })
    toggle.onchange = () => runModTask(() => setModEnabled(modView.ctx, item, toggle.checked))
    const switchLabel = el('label', { className: 'toggleSwitch' }, toggle, el('span', { className: 'toggleSwitchSlider' }))
    if(item.required) switchLabel.setAttribute('reqmod', '')

    const row = el('div', { className: 'modRow' },
        modIcon(item.cached?.icon, name),
        el('div', { className: 'modMain' },
            el('span', { className: 'modName', textContent: name }),
            el('span', { className: 'modSub' },
                version,
                item.update && el('span', { className: 'modNewer', textContent: ` → ${item.update.version_number}` }),
                `${version ? ' · ' : ''}${source}`)),
        item.update && modButton(modText('update'), () => updateMods([item.key])),
        item.updated && modButton(modText('revert'), () => runModTask(() => ModStore.revert(modView.ctx.instanceDir, [item.key]))),
        item.kind === 'added' && modButton(Lang.queryJS('settings.remove'), () => runModTask(() => removeMod(item))),
        switchLabel)
    row.dataset.search = `${name} ${item.name}`.toLowerCase()
    row.toggleAttribute('enabled', item.enabled)
    return row
}

async function removeMod(item){
    if(!await DropinModUtil.deleteDropinMod(modView.ctx.modsDir, item.key)){
        modDialog(modText('errorTitle'), Lang.queryJS('settings.deleteMod'), [[item.name, '']])
    }
}

function renderInstalled(){
    const { items, online } = modView
    const groups = [
        ['settingsReqModsContent', items.filter(i => i.kind === 'pack' && i.required)],
        ['settingsOptModsContent', items.filter(i => i.kind === 'pack' && !i.required)],
        ['settingsDropinModsContent', items.filter(i => i.kind === 'added')]
    ]
    for(const [id, list] of groups){
        byId(id).replaceChildren(...list.map(installedRow))
    }
    byId('modInstalledCount').textContent = `(${items.length})`
    byId('modInstalledSearch').placeholder = modText('searchInstalled')

    const updates = items.filter(i => i.update).length
    byId('modUpdateAll').hidden = updates === 0
    byId('modUpdateAll').textContent = modText('updateAll', { count: updates })
    byId('modRevertAll').hidden = !items.some(i => i.updated)

    let status = ''
    if(online === false) status = modText('errorOffline')
    else if(online && items.some(i => i.kind === 'pack' && !i.exists)) status = modText('launchFirst')
    else if(online) status = modText(updates ? 'updatesFound' : 'upToDate', { count: updates })
    byId('modInstalledStatus').textContent = status
    filterInstalled()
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
 * Run something that changes files, one at a time, then redraw.
 */
async function runModTask(task){
    if(modBusy) return
    modBusy = true
    byId('settingsModsContainer').setAttribute('busy', '')
    byId('modProgress').hidden = false
    try {
        await task()
    } catch(err) {
        modError(err)
    } finally {
        modBusy = false
        byId('settingsModsContainer').removeAttribute('busy')
        byId('modProgress').hidden = true
        await refreshModsTab()
    }
}

/**
 * Update the given mods as one set: what they newly need comes along, and
 * anything that would clash is left alone.
 */
function updateMods(keys){
    return runModTask(async () => {
        const { ctx } = modView
        const chosen = modView.items.filter(i => keys.includes(i.key) && i.update)
        const installed = installedProjects(modView.items)
        const entries = [], blocked = []
        for(const item of chosen){
            const plan = await ModStore.resolveInstall(modrinth, item.update, { loader: ctx.loader, gameVersion: ctx.gameVersion, installed })
            if(plan.error){
                blocked.push([item.name, await dependencyText(plan)])
                continue
            }
            entries.push({ item, version: item.update })
            for(const version of plan.versions.slice(1)){
                if(!entries.some(e => e.version.project_id === version.project_id)) entries.push({ version, parent: item.key })
            }
        }
        if(entries.length){
            const items = await withMetadata(modView.items)
            const staged = await ModStore.stage(modrinth, ctx.instanceDir, entries)
            for(const entry of staged) entry.meta = await ModCompat.readModMetadata(entry.path)
            const result = ModStore.checkStaged(items.filter(i => !i.unused), staged, ctx.environment)
            const names = modNames(items)
            const stopped = new Set(result.blocked.map(b => b.entry.item?.key))
            blocked.push(...result.blocked.map(b => [b.entry.item?.name ?? b.entry.meta?.name, reasonText(b.problem, names)]))
            await ModStore.commit(ctx.instanceDir, result.ok.filter(e => !stopped.has(e.parent)), { modsDir: ctx.modsDir, trash: trashFile })
        }
        if(blocked.length) modDialog(modText('blockedTitle'), modText('blockedDesc'), blocked)
    })
}

async function dependencyText({ error, project }){
    const [info] = await modrinth.projects([project]).catch(() => [])
    return modText(`dependency_${error}`, { name: info?.title ?? project })
}

/* Browse Modrinth */

let browse = { offset: 0, hits: [], total: 0, generation: 0, loaded: false }

function resetBrowse(){
    browse = { offset: 0, hits: [], total: 0, generation: browse.generation + 1, loaded: false }
    byId('modBrowseResults').replaceChildren()
    byId('modBrowseMore').hidden = true
    if(!byId('modBrowsePane').hidden) searchModrinth()
}

async function searchModrinth(more = false){
    const { ctx } = modView
    const generation = ++browse.generation
    const offset = more ? browse.offset + MOD_PAGE : 0
    const status = byId('modBrowseStatus')
    status.textContent = modText('searching')
    try {
        const result = await modrinth.search({
            query: byId('modBrowseSearch').value.trim(),
            sort: byId('modSortSelected').dataset.sort,
            loader: ctx.loader,
            gameVersion: ctx.gameVersion,
            offset,
            limit: MOD_PAGE
        })
        // Marking what is installed needs to know what each file is.
        const { items } = await identify(modView.items)
        if(generation !== browse.generation) return
        modView.items = modView.items.map(item => ({ ...item, current: items.find(i => i.key === item.key)?.current ?? item.current }))
        browse = { offset, hits: more ? [...browse.hits, ...result.hits] : result.hits, total: result.total_hits, generation, loaded: true }
        renderBrowse()
    } catch(err) {
        if(generation !== browse.generation) return
        loggerMods.warn('Search failed.', err)
        status.textContent = modText('errorOffline')
    }
}

function renderBrowse(){
    const { ctx } = modView
    const installed = installedProjects(modView.items)
    byId('modBrowseResults').replaceChildren(...browse.hits.map(hit => {
        const link = el('a', { href: `https://modrinth.com/mod/${encodeURIComponent(hit.slug)}`, textContent: modText('view') })
        return el('div', { className: 'modRow' },
            modIcon(hit.icon_url, hit.title),
            el('div', { className: 'modMain' },
                el('span', { className: 'modName', textContent: hit.title }),
                el('span', { className: 'modSub', textContent: hit.description }),
                el('span', { className: 'modSub' },
                    `${modText('downloads', { count: Intl.NumberFormat(undefined, { notation: 'compact' }).format(hit.downloads) })} · ${hit.license.replace(/^LicenseRef-(.+)$/, (_, name) => name.replaceAll('-', ' '))} · `,
                    link)),
            installed.has(hit.project_id)
                ? el('span', { className: 'modDone', textContent: modText('installed') })
                : modButton(modText('install'), () => installMod(hit)))
    }))
    byId('modBrowseStatus').textContent = browse.hits.length
        ? modText('showing', { loader: ctx.loader === 'fabric' ? 'Fabric' : 'Forge', version: ctx.gameVersion })
        : modText('noResults')
    byId('modBrowseMore').hidden = browse.hits.length >= browse.total
}

function installMod(hit){
    return runModTask(async () => {
        const { ctx } = modView
        // Without the pack's files there is no telling what is already there.
        if(readInventory(ctx).some(i => !i.exists)) return modDialog(modText('blockedTitle'), modText('launchFirst'))
        const { items } = await identify(await withMetadata(readInventory(ctx)))
        const version = Modrinth.preferredVersion(await modrinth.projectVersions(hit.project_id, ctx.loader, ctx.gameVersion))
        if(!version) return modDialog(modText('errorTitle'), modText('noVersion'))
        const plan = await ModStore.resolveInstall(modrinth, version, { loader: ctx.loader, gameVersion: ctx.gameVersion, installed: installedProjects(items) })
        if(plan.error) return modDialog(modText('blockedTitle'), modText('blockedDesc'), [[hit.title, await dependencyText(plan)]])

        const staged = await ModStore.stage(modrinth, ctx.instanceDir, plan.versions.map(v => ({ version: v })))
        for(const entry of staged) entry.meta = await ModCompat.readModMetadata(entry.path)
        const result = ModStore.checkStaged(items.filter(i => !i.unused), staged, ctx.environment)
        if(result.blocked.length){
            await ModStore.discard(ctx.instanceDir)
            const names = modNames(items)
            return modDialog(modText('blockedTitle'), modText('blockedDesc'), [[hit.title, reasonText(result.blocked[0].problem, names)]])
        }
        await ModStore.commit(ctx.instanceDir, staged, { modsDir: ctx.modsDir, trash: trashFile })
        await refreshModsAfterInstall()
    })
}

// The new files have to be identified before the results can say they are installed.
async function refreshModsAfterInstall(){
    modView.items = (await identify(readInventory(modView.ctx))).items
    renderBrowse()
}

/* Bindings */

function selectModPane(name){
    for(const pane of ['Installed', 'Browse']){
        byId(`modTab${pane}`).setAttribute('aria-selected', String(pane === name))
        byId(`mod${pane}Pane`).hidden = pane !== name
    }
    if(name === 'Browse'){
        byId('modBrowseSearch').placeholder = modText('searchModrinth')
        renderSort()
        if(browse.loaded) renderBrowse()
        else searchModrinth()
    }
}

function renderSort(){
    const selected = byId('modSortSelected')
    selected.textContent = modText(`sort_${selected.dataset.sort}`)
    byId('modSortOptions').replaceChildren(...MOD_SORTS.map(sort => el('div', {
        textContent: modText(`sort_${sort}`),
        onclick: () => {
            selected.dataset.sort = sort
            renderSort()
            searchModrinth()
        }
    })))
}

byId('modTabInstalled').onclick = () => selectModPane('Installed')
byId('modTabBrowse').onclick = () => selectModPane('Browse')
byId('modInstalledSearch').oninput = filterInstalled
byId('modUpdateAll').onclick = () => updateMods(modView.items.filter(i => i.update).map(i => i.key))
byId('modRevertAll').onclick = () => runModTask(() => ModStore.revert(modView.ctx.instanceDir, modView.items.filter(i => i.updated).map(i => i.key)))
byId('modBrowseMore').onclick = () => searchModrinth(true)

let modSearchTimer
byId('modBrowseSearch').oninput = () => {
    clearTimeout(modSearchTimer)
    // One request per pause in typing, not one per letter.
    modSearchTimer = setTimeout(() => {
        byId('modSortSelected').dataset.sort = byId('modBrowseSearch').value.trim() ? 'relevance' : 'downloads'
        renderSort()
        searchModrinth()
    }, 400)
}

// Escape in a search box empties it, instead of leaving the settings.
for(const id of ['modInstalledSearch', 'modBrowseSearch']){
    byId(id).addEventListener('keydown', e => {
        if(e.key === 'Escape' && e.target.value){
            e.stopPropagation()
            e.target.value = ''
            e.target.oninput()
        }
    })
}

// Ask Modrinth when the tab comes on screen, not when the launcher starts.
new IntersectionObserver(([entry]) => {
    if(entry.isIntersecting && modView.ctx) refreshModsTab()
}).observe(byId('settingsTabMods'))
