/**
 * Script for the Worlds tab of settings.ejs.
 */

// Kept for each world when the player has asked for old ones to be cleared.
const BACKUPS_KEPT = 5

const worldText = (key, values) => Lang.queryJS(`worlds.${key}`, values)
const backupLabel = name => name.endsWith('_auto') ? `${backupDate(name)} \u00b7 ${Lang.queryJS('settings.backupAuto')}` : backupDate(name)

let worldsDrawn = 0

/** Draws the worlds and the backups of the selected version. Never throws, the tab says when it could not. */
async function prepareWorldsTab(){
    const round = ++worldsDrawn
    const status = document.getElementById('worldStatus')
    const list = document.getElementById('worldList')
    const instanceDir = selectedInstanceDir()
    try {
        const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
        const worlds = await DropinModUtil.listWorlds(instanceDir)
        if(round !== worldsDrawn) return
        const playable = mcVersionAtLeast('1.20', serv.rawServer.minecraftVersion)
        status.textContent = worlds.length === 0 ? Lang.queryJS('settings.backupNone') : worldText(playable ? 'count' : 'tooOld', { count: worlds.length })
        const rows = worlds.map(world => worldRow(instanceDir, world, playable, worlds.some(other => other !== world && other.name === world.name)))
        list.replaceChildren(...rows.map(({ row }) => row))

        const backups = await DropinModUtil.listBackups(instanceDir)
        if(round !== worldsDrawn) return
        document.getElementById('settingsBackupList').replaceChildren(...backups.map(backup => backupRow(instanceDir, backup)))

        // Measured last and one after another, since a world can have thousands of files.
        for(const [i, world] of worlds.entries()){
            const size = await DropinModUtil.folderSize(world.dir).catch(() => null)
            if(round !== worldsDrawn) return
            if(size !== null) rows[i].showSize(size)
        }
    } catch(err) {
        console.error('Could not list the worlds', err)
        if(round === worldsDrawn) status.textContent = worldText('failed')
    }
}

function worldRow(instanceDir, world, playable, sharesName){
    const about = size => [
        world.minecraft,
        size && fileSize(size),
        world.played > 0 && shotDate(world.played),
        // Two worlds can have the same name, but not the same folder.
        sharesName && world.folder
    ].filter(Boolean).join(' \u00b7 ')
    const button = (key, onclick) => Object.assign(modButton(worldText(key), onclick), { ariaLabel: `${worldText(key)}: ${world.name}` })
    const sub = el('span', { className: 'modSub', textContent: about() })
    const restore = Object.assign(modButton(Lang.queryJS('settings.restore'), () => askRestore(instanceDir, world.backups.map(backup => ({ backup, world: world.folder, label: backupLabel(backup) })))), {
        ariaLabel: `${Lang.queryJS('settings.restore')}: ${world.name}`,
        disabled: world.backups.length === 0,
        title: world.backups.length === 0 ? worldText('noBackup') : ''
    })
    const icon = modIcon(world.icon, world.name)
    // A picture that is not one gives way to the letter.
    icon.onerror = () => icon.replaceWith(modIcon(null, world.name))
    const row = el('div', { className: 'modRow worldRow' },
        icon,
        el('div', { className: 'modMain' },
            el('span', { className: 'modName', textContent: world.name, title: world.folder }),
            sub),
        playable && Object.assign(button('play', () => playWorld(instanceDir, world)), { title: worldText('playTitle', { world: world.name }) }),
        el('div', { className: 'worldActions' },
            button('backup', () => backUpWorlds(instanceDir, world)),
            restore,
            button('folder', () => shell.openPath(world.dir)),
            button('delete', () => askDeleteWorld(instanceDir, world))))
    return { row, showSize: size => sub.textContent = about(size) }
}

async function playWorld(instanceDir, world){
    // A world that is open cannot be opened twice.
    const why = savesBusy(instanceDir)
    if(why) return tellSettings(worldText('play'), Lang.queryJS(why), { tone: 'warning', items: [[Lang.queryJS('settings.mapWorld'), world.name]] })
    if(await leaveSettings()) requestLaunch({ world: world.folder })
}

function askDeleteWorld(instanceDir, world){
    const title = worldText('deleteTitle')
    const busy = () => {
        const why = savesBusy(instanceDir)
        if(why) tellSettings(title, Lang.queryJS(why), { tone: 'warning' })
        return why
    }
    if(busy()) return
    setOverlayContent(title, worldText('deleteContent'), worldText('delete'), Lang.queryJS('landing.cancel'))
    setOverlayExtras({ tone: 'warning', items: [[Lang.queryJS('settings.mapWorld'), world.name], [Lang.queryJS('settings.restoredAs'), world.folder], [worldText('backups'), world.backups.length]] })
    setOverlayHandler(async () => {
        // The game may have started while the question was open.
        if(busy()) return
        toggleOverlay(false)
        try {
            await changeMods(() => DropinModUtil.trash(world.dir))
        } catch(err) {
            console.error('Could not delete the world', err)
            tellSettings(title, worldText('deleteFailed'), { tone: 'error', detail: err.message.split(',')[0] })
        }
        drawContinue()
        await prepareWorldsTab()
    })
    setDismissHandler(null)
    toggleOverlay(true, true)
}

function backupRow(instanceDir, backup){
    const restore = modButton(Lang.queryJS('settings.restore'), () => askRestore(instanceDir, backup.worlds.map(world => ({ backup: backup.name, world, label: world }))))
    restore.disabled = backup.worlds.length === 0
    return el('div', { className: 'settingsBackupRow' },
        el('div', { className: 'modMain' },
            el('span', { className: 'modName', textContent: backupLabel(backup.name) }),
            el('span', { className: 'modSub', textContent: `${backup.worlds.join(', ')} \u00b7 ${fileSize(backup.size)}`, title: backup.worlds.join(', ') })),
        restore,
        modButton(Lang.queryJS('settings.deleteBackup'), () => askDeleteBackup(backup)))
}

/** Asks which one to restore: the worlds of one backup, or the backups of one world. */
function askRestore(instanceDir, choices){
    const title = Lang.queryJS('settings.restoreTitle')
    setOverlayContent(title, Lang.queryJS('settings.restoreContent'), Lang.queryJS('settings.restore'), Lang.queryJS('landing.cancel'))
    setOverlayExtras({ choices: choices.map(({ label }, i) => ({ value: String(i), label })), chosen: '0' })
    setOverlayHandler(async () => {
        const { backup, world } = choices[overlayChoice()]
        const why = savesBusy(instanceDir)
        if(why) return tellSettings(title, Lang.queryJS(why), { tone: 'warning' })
        tellSettings(title, Lang.queryJS('settings.restoring'), { busy: true })
        try {
            const name = await changeMods(() => DropinModUtil.restoreWorld(instanceDir, backup, world))
            drawContinue()
            await prepareWorldsTab()
            tellSettings(title, Lang.queryJS('settings.restored'), { tone: 'success', items: [[Lang.queryJS('settings.restoredAs'), name]] })
        } catch(err) {
            console.error('Could not restore the world', err)
            tellSettings(title, Lang.queryJS('settings.restoreFailed'), { tone: 'error', detail: err.message.split(',')[0] })
        }
    })
    setDismissHandler(null)
    toggleOverlay(true, true)
}

function askDeleteBackup(backup){
    const title = Lang.queryJS('settings.deleteBackupTitle')
    setOverlayContent(title, Lang.queryJS('settings.deleteBackupContent'), Lang.queryJS('settings.deleteBackup'), Lang.queryJS('landing.cancel'))
    setOverlayExtras({ tone: 'warning', items: [[Lang.queryJS('settings.backupOf'), backupDate(backup.name)]] })
    setOverlayHandler(async () => {
        toggleOverlay(false)
        try {
            await DropinModUtil.trash(backup.dir)
        } catch(err) {
            console.error('Could not delete the backup', err)
            tellSettings(title, Lang.queryJS('settings.deleteBackupFailed'), { tone: 'error', detail: err.message.split(',')[0] })
        }
        await prepareWorldsTab()
    })
    setDismissHandler(null)
    toggleOverlay(true, true)
}

/** Backs up one world, or all of them. */
async function backUpWorlds(instanceDir, world = null){
    const title = Lang.queryJS('settings.backupTitle')
    const why = savesBusy(instanceDir)
    if(why) return tellSettings(title, Lang.queryJS(why), { tone: 'warning' })

    try {
        const count = await DropinModUtil.countWorlds(instanceDir)
        if(count === 0) return tellSettings(title, Lang.queryJS('settings.backupNone'))

        tellSettings(title, Lang.queryJS('settings.backupWorking'), { busy: true })
        const folder = await changeMods(async () => {
            const made = await DropinModUtil.backupWorlds(instanceDir, { world: world?.folder })
            if(ConfigManager.getPruneBackups()){
                // To the trash, so a backup cleared this way can still be had back.
                for(const old of DropinModUtil.backupsToClear(await DropinModUtil.listBackups(instanceDir), BACKUPS_KEPT)){
                    await DropinModUtil.trash(old.dir).catch(err => console.warn('Could not clear an old backup', err))
                }
            }
            return made
        })
        await prepareWorldsTab()

        setOverlayContent(title, Lang.queryJS('settings.backupDone'), Lang.queryJS('settings.backupOpen'), Lang.queryJS('settings.ok'))
        setOverlayExtras({ tone: 'success', items: [world ? [Lang.queryJS('settings.mapWorld'), world.name] : [Lang.queryJS('settings.backupCount'), count]] })
        setOverlayHandler(() => {
            shell.openPath(folder)
            toggleOverlay(false)
        })
        setDismissHandler(null)
        toggleOverlay(true, true)
    } catch(err) {
        console.error('Could not back up the worlds', err)
        // Keep the reason, such as ENOSPC: no space left on device, and drop the long file paths.
        tellSettings(title, Lang.queryJS('settings.backupFailed'), { tone: 'error', detail: err.message.split(',')[0] })
    }
}

document.getElementById('settingsBackupButton').onclick = () => backUpWorlds(selectedInstanceDir())
// The game may have been played since the settings were opened.
document.getElementById('settingsNavWorlds').addEventListener('click', prepareWorldsTab)
