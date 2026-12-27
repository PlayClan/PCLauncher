/**
 * The player's own versions in the version select of overlay.ejs.
 * Names are set with textContent here, never as HTML.
 */

// The version being renamed, or null while the form makes a new one.
let renamedVersion = null

const versionElement = id => document.getElementById(id)
const overlayText = (key, names) => Lang.queryJS(`overlay.${key}`, names)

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
    versionElement('customMinecraftField').hidden = renamedVersion != null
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
    name.placeholder = select.value
    status.textContent = ''
    submit.disabled = false
    select.focus()
}

/** Brings the launcher up to date with a changed list of the player's versions. */
async function applyCustomVersions(){
    const distro = await DistroAPI.getDistribution()
    DistroAPI.listCustomVersions()
    syncModConfigurations(distro)
    ensureJavaSettings(distro)
    return distro
}

async function createVersion(minecraft, name){
    // Also leaves the version file on disk, for a later start without a connection.
    const versionJson = await new MojangIndexProcessor(ConfigManager.getCommonDirectory(), minecraft).getVersionJson()
    const record = CustomVersions.newRecord(minecraft, name, CustomVersions.javaMajor(versionJson))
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
versionElement('customMinecraft').onchange = e => {
    versionElement('customName').placeholder = e.target.value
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
            await createVersion(versionElement('customMinecraft').value, name)
        }
    } catch(err) {
        console.error('Could not save the version', err)
        versionElement('customStatus').textContent = overlayText('createFailed')
        submit.disabled = false
    }
}
