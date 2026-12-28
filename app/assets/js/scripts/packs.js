/**
 * Script for the Packs tab of settings.ejs: shader and resource packs, here and on
 * Modrinth. It shares its helpers with mods.js.
 *
 * Pack names and descriptions are untrusted and are only ever set as text.
 */
const PackStore = require('./assets/js/packstore')

// What the Packs tab currently shows. online is null until Modrinth has answered.
let packView = { ctx: null, items: [], online: null, generation: 0 }
let packScan = 0
let packBusy = false
// The line above the list while a pack update runs.
let packLine = ''
// The kind being browsed on Modrinth.
let packKind = 'shader'

const packText = (key, values) => Lang.queryJS(`packs.${key}`, values)
// Pack makers colour file names with Minecraft's section sign codes.
const packTitle = fileName => fileName.replace(/\.zip$/, '').replace(/\u00a7./g, '').trim()

/* What is installed */

async function packContext(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    return {
        serv,
        instanceDir: path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id),
        gameVersion: serv.rawServer.minecraftVersion,
        fabric: CustomVersions.usesIris(serv),
        shipped: PackStore.shippedFiles(serv.modules)
    }
}

async function readPacks(ctx){
    const read = async (kind, file) => {
        const { folder } = PackStore.PACK_KINDS[kind]
        const full = path.join(ctx.instanceDir, folder, file)
        const stat = await fs.promises.stat(full).catch(() => null)
        if(!stat) return null
        const pack = kind === 'texture' ? await DropinModUtil.readResourcepack(ctx.instanceDir, file) : {}
        return {
            key: `${kind}/${file}`,
            kind,
            file,
            path: full,
            // An unpacked resource pack is a folder, Modrinth cannot know it.
            isFile: stat.isFile(),
            name: packTitle(file),
            description: pack.description,
            art: pack.icon,
            cacheId: stat.isFile() ? ModCache.fileId(full) : null,
            shipped: ctx.shipped.has(`${folder}/${file}`)
        }
    }
    const shaders = DropinModUtil.scanForShaderpacks(ctx.instanceDir).slice(1).map(p => read('shader', p.fullName))
    const textures = DropinModUtil.scanForResourcepacks(ctx.instanceDir).map(file => read('texture', file))
    return (await Promise.all([...shaders, ...textures])).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name))
}

/** Ask Modrinth what each pack is. Adds sha1 and version to the items. */
async function identifyPacks(items){
    const hashed = await Promise.all(items.map(async item => ({ ...item, sha1: item.isFile ? await sha1Of(item.path) : null })))
    const current = await modrinth.versionsByHash(hashed.map(i => i.sha1).filter(Boolean))
    return { items: hashed.map(item => ({ ...item, current: current[item.sha1] })), current }
}

/**
 * The copies of Iris in a version the player made, when none of them is on. Null when
 * there is nothing to say: it is on, or the version is not one that shaders need it in.
 */
async function missingIris(serv){
    if(!serv.rawServer.custom || !CustomVersions.usesIris(serv)) return null
    const mods = await withMetadata(readInventory(modContext(serv)))
    // Its NeoForge build says nothing a Fabric reader understands, the file name has to do.
    const copies = mods.filter(i => i.meta?.id === 'iris' || /^iris[-_+.]/i.test(i.name))
    return copies.some(i => i.enabled) ? null : copies
}

/**
 * Read the packs of the selected version and draw them. Modrinth is only asked
 * while the tab is on screen.
 */
async function refreshPacksTab(check = false){
    const scan = ++packScan
    const ctx = await packContext()
    const changed = packView.ctx?.serv.rawServer.id !== ctx.serv.rawServer.id
    if(!changed && packBusy) return
    const read = await readPacks(ctx)
    const iris = await missingIris(ctx.serv)
    // A newer scan may have started while this one was reading. Only the newest one draws.
    if(scan !== packScan) return

    const known = new Map(changed ? [] : packView.items.map(i => [`${i.key} ${i.cacheId}`, i]))
    const items = read.map(item => {
        const old = known.get(`${item.key} ${item.cacheId}`)
        return { ...item, current: old?.current, update: old?.update, cached: modCache.lookup(item.cacheId) }
    })
    packView = { ctx, items, iris, irisBuild: changed ? null : packView.irisBuild, online: changed ? null : packView.online, error: packView.error, generation: scan }
    renderPacks()
    if(changed) packBrowser.reset()
    for(const [id, kind, add] of [
        ['settingsShaderpackButton', 'shader', DropinModUtil.addShaderpacks],
        ['settingsResourcepackButton', 'texture', DropinModUtil.addResourcepacks]
    ]){
        bindFolderDropButton(byId(id), () => path.join(ctx.instanceDir, PackStore.PACK_KINDS[kind].folder), async files => {
            if(refuseWhileRunning(ctx)) return
            add(files, ctx.instanceDir)
            await refreshPacksTab()
        })
    }
    // Not awaited, opening the settings must not wait for the network.
    if((check || checksItself()) && byId('settingsTabPacks').offsetParent) checkPackUpdates()
}

async function checkPackUpdates(){
    const { ctx, generation } = packView
    packView.checking = true
    renderPacks()
    let pictures = []
    try {
        const { items, current } = await identifyPacks(packView.items)
        const updates = new Map()
        for(const [kind, { loader }] of Object.entries(PackStore.PACK_KINDS)){
            const list = items.filter(i => i.kind === kind && i.current)
            const released = list.filter(i => i.current.version_type === 'release').map(i => i.sha1)
            const other = list.filter(i => i.current.version_type !== 'release').map(i => i.sha1)
            const releases = await modrinth.latestByHash(released, loader, ctx.gameVersion, ['release'])
            const latest = await modrinth.latestByHash(other, loader, ctx.gameVersion)
            for(const { item, version } of PackStore.planPackUpdates(list, { current, releases, latest })){
                updates.set(item.key, version)
            }
        }
        // Offered only where Iris has a build for this version.
        const irisBuild = packView.iris?.length === 0
            ? Modrinth.preferredVersion(await modrinth.projectVersions('iris', modContext(ctx.serv).loaders, ctx.gameVersion))
            : null
        const ids = [...new Set(items.map(i => i.current?.project_id).filter(Boolean))]
        const projects = new Map((await modrinth.projects(ids)).map(p => [p.id, p]))
        if(generation !== packView.generation) return
        pictures = items.filter(i => projects.has(i.current?.project_id)).map(i => {
            const project = projects.get(i.current.project_id)
            return { id: i.cacheId, title: project.title, iconUrl: project.icon_url }
        })
        packView.items = items.map(item => ({ ...item, cached: modCache.lookup(item.cacheId), update: updates.get(item.key) }))
        packView.irisBuild = irisBuild
        packView.online = true
    } catch(err) {
        if(generation !== packView.generation) return
        loggerMods.warn('Pack update check failed.', err)
        packView.online = false
        packView.error = err
    }
    packView.checking = false
    packView.waiting = new Set(pictures.filter(p => !modCache.lookup(p.id)).map(p => p.id))
    renderPacks()

    if(!pictures.length) return
    try {
        await modCache.remember(modrinth, pictures, id => {
            if(generation !== packView.generation) return
            packView.waiting.delete(id)
            packView.items = packView.items.map(item => item.cacheId === id ? { ...item, cached: modCache.lookup(id) } : item)
            renderPacks()
        })
    } catch(err) {
        loggerMods.warn('Could not save pack icons.', err)
    }
}

/* Drawing */

function packRow(item, selected){
    const name = item.cached?.title ?? item.name
    const loading = !item.cached && !item.art && ((packView.checking && item.isFile) || Boolean(packView.waiting?.has(item.cacheId)))
    const version = item.current?.version_number
    const step = rowSteps.get(item.path)
    const source = modText(item.shipped ? 'sourcePack' : 'sourceAdded')
    const about = [
        modIcon(item.cached?.icon ?? item.art, name, loading),
        el('div', { className: 'modMain' },
            el('span', { className: 'modName', textContent: name }),
            el('span', { className: 'modSub' },
                version && (step ? version : versionButton(version, button => choosePackVersion(item, button))),
                item.update && el('span', { className: 'modNewer', textContent: ` → ${item.update.version_number}` }),
                `${version ? ' · ' : ''}${source}`),
            item.description && el('span', { className: 'modSub', textContent: item.description }))
    ]
    const actions = step ? [stepLabel(step)] : [
        item.update && modButton(modText('update'), () => updatePacks([item.key])),
        // The pack's own files would only be downloaded again.
        !item.shipped && modButton(Lang.queryJS('settings.remove'), () => runPackTask(ctx => removePack(ctx, item)))
    ]
    const row = item.kind === 'shader'
        ? shaderChoice(item.file, name, selected, about, actions)
        : el('div', { className: 'modRow' }, ...about, ...actions.filter(Boolean))
    if(step) row.dataset.step = step
    row.dataset.key = item.key
    row.toggleAttribute('enabled', true)
    return row
}

/** A row that is also the choice of which shader the game uses. */
function shaderChoice(file, name, selected, about, actions = []){
    const radio = el('input', { type: 'radio', name: 'shaderPack', checked: selected, ariaLabel: name })
    radio.onchange = () => useShader(file)
    const row = el('div', { className: 'modRow' }, el('label', { className: 'packPick' }, radio, ...about), ...actions.filter(Boolean))
    row.toggleAttribute('selected', selected)
    row.toggleAttribute('enabled', true)
    return row
}

function useShader(file){
    const { ctx } = packView
    try {
        // While an update is moving files the choice is left alone.
        if(!packBusy && !refuseWhileRunning(ctx)) DropinModUtil.setEnabledShaderpack(ctx.instanceDir, file, ctx.fabric)
    } catch(err) {
        modError(err)
    }
    renderPacks()
}

function renderPacks(){
    const { ctx, items, online, checking } = packView
    const chosen = DropinModUtil.getEnabledShaderpack(ctx.instanceDir, ctx.fabric)
    const off = shaderChoice('OFF', Lang.queryJS('dropinmodutil.off'), chosen === 'OFF',
        [el('div', { className: 'modMain' }, el('span', { className: 'modName', textContent: Lang.queryJS('dropinmodutil.off') }))])
    off.dataset.key = 'shader/OFF'
    // Removing the newer copy brings the old one back.
    const old = PackStore.supersededPacks(items)
    const shown = items.filter(i => !old.has(i.key) || (i.kind === 'shader' && i.file === chosen))
    const textures = shown.filter(i => i.kind === 'texture')

    keepFocus('packInstalledPane', () => {
        byId('settingsShaderpackContent').replaceChildren(off, ...shown.filter(i => i.kind === 'shader').map(i => packRow(i, i.file === chosen)))
        byId('settingsResourcepackContent').replaceChildren(...textures.length
            ? textures.map(i => packRow(i))
            : [el('p', { className: 'settingsResourcepackEmpty', textContent: Lang.queryJS('settings.resourcepacksEmpty') })])
    })
    byId('packInstalledCount').textContent = `(${shown.length})`

    const updates = items.filter(i => i.update).length
    byId('packUpdateAll').hidden = updates === 0
    byId('packUpdateAll').textContent = modText('updateAll', { count: updates })

    const notStarted = [...ctx.shipped].some(f => f.startsWith('shaderpacks/') && !fs.existsSync(path.join(ctx.instanceDir, f)))
    byId('packStartNote').querySelector('span').textContent = packText('notDownloaded')
    drawStartNote('pack', ctx.serv.rawServer.id, notStarted)

    drawIrisNote()

    let status = ''
    if(packLine) status = packLine
    else if(checking) status = modText('checking')
    else if(online === false) status = errorText(packView.error)
    else if(online && updates) status = packText('updatesFound', { count: updates })
    else if(online && items.some(i => i.current)) status = packText('upToDate')
    byId('packInstalledStatus').textContent = status
    showPackProgress()
}

function drawIrisNote(){
    const { iris, irisBuild } = packView
    const note = byId('packIrisNote')
    const off = iris?.[0]
    note.hidden = !off && !(iris && irisBuild)
    if(note.hidden) return
    note.querySelector('span').textContent = packText(off ? 'irisOff' : 'irisNeeded')
    const button = note.querySelector('button')
    button.textContent = packText(off ? 'irisTurnOn' : 'irisInstall')
    button.disabled = packBusy
    button.onclick = () => off ? runPackTask(ctx => setModEnabled(modContext(ctx.serv), off, true)) : installIris(irisBuild)
}

/** Iris goes in as a mod, with what it needs. */
function installIris(version){
    return runPackTask(async ctx => {
        const mods = modContext(ctx.serv)
        const { items } = await identify(await withMetadata(readInventory(mods)))
        packLine = modText('downloading', { n: 1, total: 1, name: 'Iris' })
        renderPacks()
        try {
            await putIn(mods, items, { version, name: 'Iris' })
        } finally {
            packLine = ''
        }
    })
}

function showPackProgress(){
    byId('packProgress').hidden = !(packBusy || packView.checking)
}

/* Changes */

/** Run something that changes files, one at a time, then redraw. Works like runModTask. */
async function runPackTask(task){
    if(packBusy) return
    const { ctx } = packView
    packBusy = true
    byId('settingsPacksContainer').setAttribute('busy', '')
    showPackProgress()
    try {
        await changeMods(() => refuseWhileRunning(ctx) || task(ctx))
    } catch(err) {
        modError(err)
    } finally {
        packBusy = false
        byId('settingsPacksContainer').removeAttribute('busy')
        showPackProgress()
        await refreshPacksTab(packView.online)
    }
}

async function choosePackVersion(item, button){
    const { ctx, items } = packView
    // Marks the versions the distribution brings.
    const shipped = items.filter(i => i.kind === item.kind && i.shipped && i.isFile).map(i => i.path)
    const name = item.cached?.title ?? item.name
    const here = items.filter(i => i === item || (i.shipped && i.current?.project_id === item.current.project_id)).map(i => i.current)
    const version = await pickVersion(button, { name, project: item.current.project_id,
        loader: PackStore.PACK_KINDS[item.kind].loader, gameVersion: ctx.gameVersion, installed: item.current.id, shipped, here })
    if(!version || version.id === item.current.id) return
    // Going back to a version that is still here needs no download.
    const existing = items.find(i => i.kind === item.kind && i.current?.id === version.id)?.file
    runPackTask(async () => {
        rowSteps.set(item.path, 'downloading')
        packLine = modText('downloading', { n: 1, total: 1, name })
        renderPacks()
        try {
            await PackStore.install(modrinth, ctx.instanceDir, item.kind, version, { shipped: ctx.shipped, replaces: item.file, existing, trash: trashFile })
        } finally {
            rowSteps.clear()
            packLine = ''
        }
    })
}

function updatePacks(keys){
    // Read once: switching versions meanwhile must not swap the list underneath.
    const { items } = packView
    return runPackTask(async ctx => {
        const chosen = items.filter(i => keys.includes(i.key) && i.update)
        try {
            chosen.forEach(item => rowSteps.set(item.path, 'waiting'))
            for(const [n, item] of chosen.entries()){
                rowSteps.set(item.path, 'downloading')
                packLine = modText('downloading', { n: n + 1, total: chosen.length, name: item.cached?.title ?? item.name })
                renderPacks()
                await PackStore.install(modrinth, ctx.instanceDir, item.kind, item.update, { shipped: ctx.shipped, replaces: item.file, trash: trashFile })
                rowSteps.set(item.path, 'done')
            }
        } finally {
            rowSteps.clear()
            packLine = ''
        }
    })
}

async function removePack(ctx, item){
    const selected = item.kind === 'shader' && DropinModUtil.getEnabledShaderpack(ctx.instanceDir, ctx.fabric) === item.file
    if(!await trashFile(item.path)){
        modDialog(modText('errorTitle'), packText('removeFailed'), [[item.name, '']])
    } else if(selected) {
        DropinModUtil.setEnabledShaderpack(ctx.instanceDir, 'OFF', ctx.fabric)
    }
}

/** Mods or packs a pack says it needs and that are not here. */
async function packNeeds(ctx, packs, version){
    const mods = readInventory(modContext(ctx.serv))
    // A mod the player added is only known by its hash.
    const known = await identify(mods).catch(() => ({ items: mods }))
    const here = installedProjects(known.items)
    const missing = version.dependencies
        .filter(d => d.dependency_type === 'required' && d.project_id && !here.has(d.project_id))
        .map(d => d.project_id)
        .filter(id => !packs.some(i => i.current?.project_id === id))
    const projects = await modrinth.projects(missing).catch(() => [])
    return projects.map(p => [p.title, ''])
}

function installPack(hit, picked, kind = packKind){
    return runPackTask(async ctx => {
        const version = picked ?? Modrinth.preferredVersion(await modrinth.projectVersions(hit.project_id, PackStore.PACK_KINDS[kind].loader, ctx.gameVersion))
        if(!version) return modDialog(modText('errorTitle'), packText('noVersion'))
        await PackStore.install(modrinth, ctx.instanceDir, kind, version, { shipped: ctx.shipped, trash: trashFile })
        // The new file has to be identified before the results can say it is installed.
        const { items } = await identifyPacks(await readPacks(ctx))
        if(packView.ctx !== ctx) return
        packView.items = items.map(item => ({ ...item, cached: modCache.lookup(item.cacheId) }))
        packBrowser.render()
        const needs = await packNeeds(ctx, items, version)
        if(needs.length) modDialog(packText('needsTitle'), packText('needsDesc'), needs)
    })
}

/* Browse and bindings */

const packBrowser = createBrowser('pack', {
    query: () => {
        const { type, loader } = PackStore.PACK_KINDS[packKind]
        const { gameVersion } = packView.ctx
        return { type, loader, gameVersion, empty: packText('noResults'), showing: packText(`showing_${packKind}`, { version: gameVersion }) }
    },
    identify: async () => {
        const { ctx } = packView
        const { items } = await identifyPacks(packView.items)
        return () => {
            if(packView.ctx !== ctx) return
            packView.items = packView.items.map(item => ({ ...item, current: items.find(i => i.key === item.key)?.current ?? item.current }))
        }
    },
    installed: () => new Map(packView.items.filter(i => i.current).map(i => [i.current.project_id, true])),
    install: hit => installPack(hit),
    choose: async (hit, button) => {
        const kind = packKind
        const version = await pickVersion(button, { name: hit.title, project: hit.project_id,
            loader: PackStore.PACK_KINDS[kind].loader, gameVersion: packView.ctx.gameVersion })
        if(version) installPack(hit, version, kind)
    }
})

byId('packTabInstalled').onclick = () => selectPane('pack', 'Installed', packBrowser)
byId('packTabBrowse').onclick = async () => await askForModrinth() && selectPane('pack', 'Browse', packBrowser)
byId('packCheckNow').onclick = () => packBusy || packView.checking || checkPackUpdates()
byId('packUpdateAll').onclick = () => updatePacks(packView.items.filter(i => i.update).map(i => i.key))
for(const button of document.querySelectorAll('[data-pack-kind]')){
    button.onclick = () => {
        packKind = button.dataset.packKind
        for(const other of document.querySelectorAll('[data-pack-kind]')){
            other.setAttribute('aria-pressed', String(other === button))
        }
        packBrowser.reset()
    }
}

// Ask Modrinth when the tab comes on screen, not when the launcher starts.
new IntersectionObserver(([entry]) => {
    if(entry.isIntersecting && packView.ctx) refreshPacksTab()
}).observe(byId('settingsTabPacks'))
