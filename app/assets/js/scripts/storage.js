/**
 * Script for the Free up space button of settings.ejs.
 */
const Cleanup = require('./assets/js/cleanup')

const storageText = (key, values) => Lang.queryJS(`storage.${key}`, values)
const sizeOf = dir => fs.existsSync(dir) ? DropinModUtil.folderSize(dir) : 0

function instanceFolders(){
    const instances = ConfigManager.getInstanceDirectory()
    if(!fs.existsSync(instances)) return []
    return fs.readdirSync(instances, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(({ name }) => name)
}

/** Why the shared game files cannot be touched right now, if they cannot. */
function storageBusy(){
    const instances = ConfigManager.getInstanceDirectory()
    const played = instanceFolders().find(name => DropinModUtil.isGameAlive(path.join(instances, name)))
    return savesBusy(path.join(instances, played ?? '')) ?? (packInstall && 'settings.waitForDownloads')
}

async function findUnneeded(){
    const commonDir = ConfigManager.getCommonDirectory()
    const { servers } = await DistroAPI.getDistribution()
    return { commonDir, servers, files: await Cleanup.find({ commonDir, instancesDir: ConfigManager.getInstanceDirectory(), servers }) }
}

function storageFailed(err, text){
    console.error('Could not free up space', err)
    if(err.code === 'noVersions') return tellSettings(storageText('title'), storageText('noVersions'), { tone: 'warning' })
    tellSettings(storageText('title'), storageText(text), { tone: 'error', detail: err.message.split(',')[0] })
}

async function checkStorage(){
    const why = storageBusy()
    if(why) return tellSettings(storageText('title'), Lang.queryJS(why), { tone: 'warning' })
    tellSettings(storageText('title'), storageText('measuring'), { busy: true })
    try {
        const { commonDir, servers, files } = await findUnneeded()
        const unneeded = files.reduce((sum, { size }) => sum + size, 0)
        const instances = ConfigManager.getInstanceDirectory()
        let versions = 0
        let deleted = 0
        for(const name of instanceFolders()){
            const size = await sizeOf(path.join(instances, name))
            if(servers.some(serv => serv.rawServer.id === name)) versions += size
            else deleted += size
        }
        const items = [
            [storageText('versions'), fileSize(versions)],
            deleted > 0 && [storageText('deleted'), fileSize(deleted)],
            [storageText('shared'), fileSize(await sizeOf(commonDir) - unneeded)],
            [storageText('java'), fileSize(await sizeOf(path.join(ConfigManager.getDataDirectory(), 'runtime')))],
            [storageText('unneeded'), fileSize(unneeded)]
        ].filter(Boolean)
        // Old Forge versions write a small file at every start that would show up here each time.
        if(unneeded < 1e6) return tellSettings(storageText('title'), storageText('nothing'), { tone: 'success', items: items.slice(0, -1) })

        setOverlayContent(storageText('title'), storageText('found'), storageText('free', { size: fileSize(unneeded) }), Lang.queryJS('landing.cancel'))
        setOverlayExtras({ items })
        setOverlayHandler(freeUpSpace)
        setDismissHandler(null)
        toggleOverlay(true, true)
    } catch(err) {
        storageFailed(err, 'failed')
    }
}

async function freeUpSpace(){
    const why = storageBusy()
    if(why) return tellSettings(storageText('title'), Lang.queryJS(why), { tone: 'warning' })
    tellSettings(storageText('title'), storageText('deleting'), { busy: true })
    try {
        // Searched again, since the versions may have changed while the question was open. A launch waits for this.
        const { freed, failed } = await changeMods(async () => {
            const { commonDir, files } = await findUnneeded()
            return Cleanup.remove(commonDir, files)
        })
        tellSettings(storageText('title'), storageText(failed ? 'some' : 'done', { size: fileSize(freed), count: failed }), { tone: failed ? 'warning' : 'success' })
    } catch(err) {
        storageFailed(err, 'removeFailed')
    }
}

document.getElementById('settingsStorageButton').onclick = checkStorage
