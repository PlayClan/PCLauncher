/**
 * The player's own versions in the version select of overlay.ejs.
 * Names are set with textContent here, never as HTML.
 */

// The version being renamed, or null while the form makes a new one.
let renamedVersion = null
// Counts the loader lookups, so a late answer for an earlier choice is dropped.
let loaderLookup = 0

const versionElement = id => document.getElementById(id)
const overlayText = (key, names) => Lang.queryJS(`overlay.${key}`, names)

const OFFICIAL_SOURCE = ':official'
const forgePage = minecraft => `https://files.minecraftforge.net/net/minecraftforge/forge/index_${encodeURIComponent(minecraft)}.html`

/** What to say about a Forge installer that will not do, or null for any other error. */
function installerError(err){
    return ['notInstaller', 'wrongMinecraft', 'mismatch'].includes(err.code) ? overlayText(err.code, err.details) : null
}

/** Shows the official list, the player's list or the form. */
function showVersionPane(pane){
    versionElement('serverSelectList').hidden = pane !== 'official'
    versionElement('customSelectList').hidden = pane !== 'custom'
    versionElement('customForm').hidden = pane !== 'form'
    versionElement('versionTabOfficial').setAttribute('aria-selected', String(pane === 'official'))
    versionElement('versionTabCustom').setAttribute('aria-selected', String(pane !== 'official'))
}

function populateCustomListings(distro){
    const selected = ConfigManager.getSelectedServer()
    const rows = distro.servers.filter(serv => serv.rawServer.custom).map(serv => {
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
    })
    if(rows.length === 0){
        rows.push(Object.assign(document.createElement('p'), { className: 'customEmpty', textContent: overlayText('emptyCustom') }))
    }
    versionElement('customSelectListScrollable').replaceChildren(...rows)
}

/** @param {Object} [serv] The version to rename. Without it the form makes a new one. */
async function openCustomForm(serv){
    renamedVersion = serv?.rawServer.id ?? null
    const select = versionElement('customMinecraft')
    const name = versionElement('customName')
    const submit = versionElement('customSubmit')
    const status = versionElement('customStatus')
    for(const id of ['customMinecraftField', 'customLoaderField']){
        versionElement(id).hidden = renamedVersion != null
    }
    versionElement('customLoaderVersionField').hidden = true
    versionElement('customInstallerField').hidden = true
    versionElement('customInstaller').value = ''
    versionElement('customCopyField').hidden = true
    versionElement('customCopyFrom').replaceChildren()
    name.value = serv?.rawServer.name ?? ''
    name.placeholder = serv?.rawServer.minecraftVersion ?? ''
    submit.textContent = overlayText(renamedVersion ? 'save' : 'create')
    submit.disabled = false
    status.textContent = ''
    showVersionPane('form')
    if(renamedVersion){
        name.focus()
        return
    }

    submit.disabled = true
    status.textContent = overlayText('loadingVersions')
    const manifest = await new MojangIndexProcessor(ConfigManager.getCommonDirectory(), '').loadVersionManifest()
    // The form may have been left, or opened to rename, while Mojang answered.
    if(versionElement('customForm').hidden || renamedVersion) return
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
    if(lookup !== loaderLookup || renamedVersion) return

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
    const file = require('electron').webUtils.getPathForFile(versionElement('customInstaller').files[0])
    const version = await loaderClient(type).importInstaller({ file, commonDir: ConfigManager.getCommonDirectory(), gameVersion: minecraft })
    return { type, version }
}

async function createVersion(minecraft, name, loader){
    // Also leaves the version file on disk, for a later start without a connection.
    const versionJson = await new MojangIndexProcessor(ConfigManager.getCommonDirectory(), minecraft).getVersionJson()
    const record = CustomVersions.newRecord(minecraft, name, CustomVersions.javaMajor(versionJson), loader)
    ConfigManager.addCustomVersion(record)
    const distro = await applyCustomVersions()
    updateSelectedServer(distro.getServerById(record.id))
    toggleOverlay(false)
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

versionElement('versionTabOfficial').onclick = () => showVersionPane('official')
versionElement('versionTabCustom').onclick = () => showVersionPane('custom')
versionElement('customNew').onclick = () => openCustomForm()
versionElement('customBack').onclick = () => showVersionPane('custom')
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
        if(renamedVersion){
            await renameVersion(renamedVersion, name)
        } else {
            const minecraft = versionElement('customMinecraft').value
            const from = versionElement('customCopyFrom').value
            await createVersion(minecraft, name, await chosenLoader(minecraft))
            // The version is made by now, so a failure here is not one of saving it.
            if(from) await copyIntoNewVersion(from).catch(err => console.error('Could not copy into the new version', err))
        }
    } catch(err) {
        console.error('Could not save the version', err)
        versionElement('customStatus').textContent = installerError(err) ?? overlayText('createFailed')
        submit.disabled = false
    }
}
