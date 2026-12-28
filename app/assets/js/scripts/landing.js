/**
 * Script for landing.ejs
 */
// Requirements
const { URL }                 = require('url')
const fs                      = require('fs')
const {
    MojangRestAPI,
    getServerStatus
}                             = require('helios-core/mojang')
const {
    RestResponseStatus,
    isDisplayableError,
    mcVersionAtLeast,
    validateLocalFile
}                             = require('helios-core/common')
const {
    DistributionIndexProcessor,
    MojangIndexProcessor,
    downloadFile
}                             = require('helios-core/dl')
const {
    ensureJavaDirIsRoot,
    javaExecFromRoot,
    extractJdk
}                             = require('helios-core/java')

// Internal Requirements
const DiscordWrapper          = require('./assets/js/discordwrapper')
const CrashHelp                              = require('./assets/js/crashhelp')
const LogShare                               = require('./assets/js/logshare')
const ProcessBuilder          = require('./assets/js/processbuilder')
const ServerList              = require('./assets/js/serverlist')
const CustomVersions          = require('./assets/js/customversions')
const JavaRuntime             = require('./assets/js/javaruntime')
const CustomRepair            = require('./assets/js/customrepair')
const PatientRepair           = require('./assets/js/patientrepair')
const { patiently }           = require('./assets/js/patientdownload')
const { dialog } = require('electron')

let isGameRunning = false

// Launch Elements
const launch_content          = document.getElementById('launch_content')
const launch_details          = document.getElementById('launch_details')
const launch_progress         = document.getElementById('launch_progress')
const launch_progress_label   = document.getElementById('launch_progress_label')
const launch_details_text     = document.getElementById('launch_details_text')
const launch_cancel_button    = document.getElementById('launch_cancel_button')
const server_selection_button = document.getElementById('server_selection_button')
const user_text               = document.getElementById('user_text')
const avatarOverlay           = document.getElementById('avatarOverlay')
const settingsMediaButton     = document.getElementById('settingsMediaButton')
const shopButton              = document.getElementById('shopButton')
const image_seal              = document.getElementById('image_seal')

const loggerLanding = LoggerUtil.getLogger('Landing')

let webPort; 

const playClanStatusLinkSelector = '[data-playclan-status-link]'
document.addEventListener('click', (e) => {
    const statusLink = e.target.closest?.(playClanStatusLinkSelector)
    if(statusLink == null){
        return
    }

    e.preventDefault()
    shell.openExternal('https://status.playclan.hu')
})
document.addEventListener('dragstart', (e) => {
    if(e.target.closest?.(playClanStatusLinkSelector) != null){
        e.preventDefault()
    }
})

/* Launch Progress Wrapper Functions */

/**
 * Show/hide the loading area.
 * 
 * @param {boolean} loading True if the loading area should be shown, otherwise false.
 */
function toggleLaunchArea(loading){
    if(loading){
        launch_details.style.display = 'flex'
        launch_content.style.display = 'none'
        user_text.disabled = true
        avatarOverlay.disabled = true
        settingsMediaButton.disabled = true
        landingTabShortcuts.forEach(button => button.disabled = true)
        shopButton.disabled = true
        image_seal.disabled = true
    } else {
        launch_details.style.display = 'none'
        launch_content.style.display = 'inline-flex'
        user_text.disabled = false
        avatarOverlay.disabled = false
        settingsMediaButton.disabled = false
        landingTabShortcuts.forEach(button => button.disabled = false)
        shopButton.disabled = false
        image_seal.disabled = false
    }
    // No second launch from the server list while this one is being prepared.
    document.getElementById('serversList').inert = loading
    // The launch asks for the version list itself.
    savedListNotice.inert = loading
}

/**
 * Set the details text of the loading area.
 * 
 * @param {string} details The new text for the loading details.
 */
function setLaunchDetails(details){
    launch_details_text.innerHTML = details
}

/**
 * Set the value of the loading progress bar and display that value.
 * 
 * @param {number} percent Percentage (0-100)
 */
function setLaunchPercentage(percent){
    launch_progress.setAttribute('max', 100)
    launch_progress.setAttribute('value', percent)
    launch_progress_label.innerHTML = percent + '%'
    
    // Hide cancel button when complete/launching
    if(percent >= 100) {
        if(launch_cancel_button) launch_cancel_button.style.display = 'none'
    } else {
        if(launch_cancel_button) launch_cancel_button.style.display = 'flex'
    }
}

/**
 * A step with no percentage to show. The bar moves until the next percentage is set.
 */
function setLaunchWaiting(){
    launch_progress.removeAttribute('value')
}

/**
 * Set the value of the OS progress bar and display that on the UI.
 * 
 * @param {number} percent Percentage (0-100)
 */
function setDownloadPercentage(percent){
    remote.getCurrentWindow().setProgressBar(percent/100)
    setLaunchPercentage(percent)
}

/**
 * Enable or disable the launch button.
 * 
 * @param {boolean} val True to enable, false to disable.
 */
function setLaunchEnabled(val){
    document.getElementById('launch_button').disabled = !val
}

// Bind launch button
document.getElementById('launch_button').addEventListener('click', () => requestLaunch())

/** The server or world the current launch opens, or that it runs without mods. */
let joinTarget = null

/**
 * Launch the game, asking first when one is already running.
 *
 * @param {{hostname: string, port: number}|{world: string}|{withoutMods: boolean}|null} join The server to join, the folder of the world to open or a start without mods, if any.
 */
function requestLaunch(join = null){
    loggerLanding.info('Launching game..')
    if(isGameRunning || DropinModUtil.isGameAlive(path.join(ConfigManager.getInstanceDirectory(), ConfigManager.getSelectedServer()))){
        setOverlayContent(
            Lang.queryJS('landing.gameRunningTitle'),
            Lang.queryJS('landing.gameRunningContent'),
            Lang.queryJS('landing.launchAnyway'),
            Lang.queryJS('landing.cancel')
        )
        setOverlayExtras({ tone: 'warning' })
        setOverlayHandler(() => {
            toggleOverlay(false, false)
            launchGame(join)
        })
        setDismissHandler(() => {
            toggleOverlay(false, false)
        })
        toggleOverlay(true, true)
    } else {
        launchGame(join)
    }
}

async function launchGame(join = null) {
    joinTarget = join
    try {
        // The game reads the token when it starts, so the renewal has to finish first.
        setLaunchEnabled(false)
        const session = await validateSelectedAccount().finally(() => setLaunchEnabled(true))
        if(session === 'valid') {
            await startGame()
        } else if(session !== 'expired') {
            const reason = SIGN_IN_ERRORS[session]
            setOverlayContent(
                Lang.queryJS(reason ? `settings.${reason}Title` : 'landing.offlineSessionTitle'),
                Lang.queryJS(reason ? `settings.${reason}Desc` : 'landing.offlineSessionContent'),
                Lang.queryJS('landing.launchAnyway'),
                Lang.queryJS('landing.cancel')
            )
            setOverlayExtras({ tone: 'warning' })
            setOverlayHandler(() => {
                toggleOverlay(false, false)
                startGame().catch(showLaunchError)
            })
            setDismissHandler(() => {
                toggleOverlay(false, false)
            })
            toggleOverlay(true, true)
        }
        // 'expired' has already asked the user to sign in again.
    } catch(err) {
        showLaunchError(err)
    }
}

const continueButton = document.getElementById('continue_button')

/** The last played world of the selected version, or null. Minecraft can open one by itself from 1.20 on. */
async function lastWorld(){
    const id = ConfigManager.getSelectedServer()
    const serv = id && (await DistroAPI.getDistribution())?.getServerById(id)
    if(!serv || !mcVersionAtLeast('1.20', serv.rawServer.minecraftVersion)) return null
    return DropinModUtil.lastWorld(path.join(ConfigManager.getInstanceDirectory(), id))
}

/** The button by Start that opens the last played world. */
async function drawContinue(){
    const id = ConfigManager.getSelectedServer()
    const world = await lastWorld().catch(err => loggerLanding.warn('Could not look for the last played world', err))
    if(id !== ConfigManager.getSelectedServer()) return
    // A world that is open cannot be opened twice.
    continueButton.hidden = !world || isGameRunning
    if(world) continueButton.title = Lang.queryJS('landing.continueTitle', { world: world.name })
}

continueButton.onclick = async () => {
    // It may have been deleted since the button was drawn.
    const world = await lastWorld()
    if(!world) return drawContinue()
    if(launchBusy() || isOverlayVisible()) return
    requestLaunch({ world: world.folder })
}

function showLaunchError(err){
    loggerLanding.error('Unhandled error in during launch process.', err)
    showLaunchFailure(Lang.queryJS('landing.errorStartupTitle'), Lang.queryJS('landing.errorConsole'))
}

// Versions the question was answered for, so a retried launch does not ask twice.
const bringOverAnswered = new Set()

/**
 * Before a version is played for the first time, offer what the player had before: an older
 * version of this launcher or, for a new player, the official Minecraft Launcher.
 *
 * @returns {Promise<boolean>} Whether the launch should go on.
 */
async function offerBringOver(dist, target){
    const id = target.rawServer.id
    if(target.rawServer.custom || bringOverAnswered.has(id)) return true
    const instances = ConfigManager.getInstanceDirectory()
    let source = DropinModUtil.findVersionToBringFrom(instances, id, target.rawServer.minecraftVersion)
    const official = DropinModUtil.officialMinecraftDir()
    if(!source && !DropinModUtil.hasPlayed(instances) && await DropinModUtil.hasSomethingToImport(official)){
        source = { id: null, dir: official }
    }
    if(!source) return true

    // The official launcher's question does not use the source name.
    const names = { source: dist.getServerById(source.id)?.rawServer.name ?? source.id, target: target.rawServer.name }
    const answer = await askToBring(dist, source, target, {
        title: Lang.queryJS('landing.bringOverTitle'),
        content: Lang.queryJS(source.id ? 'landing.bringOverContent' : 'landing.bringOverOfficialContent', names),
        yes: Lang.queryJS('landing.bringOverYes'),
        no: Lang.queryJS('landing.bringOverNo')
    })
    // A launch that stops here asks again.
    if(answer) bringOverAnswered.add(id)
    return Boolean(answer)
}

/**
 * Show what a game folder holds and copy it into a version once the player agrees. Mods come
 * along between versions with the same loader, and the ones that cannot are listed.
 *
 * @param {Object} dist The distribution.
 * @param {{id: string?, dir: string}} source The folder to copy from.
 * @param {Object} target The version to copy into.
 * @param {{title: string, content: string, yes: string, no: string, failed?: string}} text The question.
 * @returns {Promise<'copied'|'declined'|false>} False when the question was left unanswered.
 */
async function askToBring(dist, source, target, text){
    const { title, content, yes, no, failed = Lang.queryJS('landing.bringOverFailed') } = text
    const items = [
        [Lang.queryJS('landing.bringOverWorlds'), await DropinModUtil.countWorlds(source.dir)],
        [Lang.queryJS('landing.bringOverScreenshots'), await DropinModUtil.countScreenshots(source.dir)]
    ].filter(([, count]) => count > 0)
    if(DropinModUtil.hasGameSettings(source.dir) || fs.existsSync(path.join(source.dir, 'servers.dat'))){
        items.push([Lang.queryJS('landing.bringOverSettings'), '\u2713'])
    }
    const from = dist.getServerById(source.id)
    let mods = modsToBring(from, target)
    // Mods for another Minecraft are looked up on Modrinth.
    const needsModrinth = mods.length > 0 && !modrinthOn() && from.rawServer.minecraftVersion !== target.rawServer.minecraftVersion
    if(needsModrinth){
        mods = []
        items.push([Lang.queryJS('landing.bringOverMods'), modText('bringOff')])
    } else if(mods.length){
        const version = target.rawServer.minecraftVersion
        items.push([Lang.queryJS('landing.bringOverMods'), from.rawServer.minecraftVersion === version ? mods.length : modText('bringCount', { count: mods.length, version })])
    }

    return new Promise(resolve => {
        let replaced = false
        // The buttons are gone with the dialog, so the launch stops. A copy already running still finishes.
        const watchReplaced = () => setOverlayReplacedHandler(() => {
            replaced = true
            resolve(false)
        })
        const finish = answer => {
            if(replaced) return
            setOverlayReplacedHandler(null)
            toggleOverlay(false)
            resolve(answer)
        }
        const tell = (message, extras, { heading = Lang.queryJS('landing.bringOverBusyTitle'), answer = false } = {}) => {
            if(replaced) return
            setOverlayReplacedHandler(null)
            setOverlayContent(heading, message, Lang.queryJS('settings.ok'))
            watchReplaced()
            setOverlayHandler(() => finish(answer))
            setOverlayExtras(extras)
            toggleOverlay(true)
        }

        setOverlayContent(title, content, yes, no)
        watchReplaced()
        const turnOn = async () => {
            setOverlayReplacedHandler(null)
            const answer = await askForModrinth()
            resolve(answer !== null && askToBring(dist, source, target, text))
        }
        setOverlayExtras({ items, option: Lang.queryJS('settings.copyPacks'), other: needsModrinth ? { label: modText('turnOn'), run: turnOn } : null })
        setOverlayHandler(async () => {
            const packs = isOverlayOptionTicked()
            // An open world would be copied half-written.
            if(isGameRunning || DropinModUtil.isGameAlive(source.dir)) return tell(Lang.queryJS('settings.backupGameRunning'), { tone: 'warning' })
            tell(Lang.queryJS('settings.copying'), { busy: true })
            try {
                const shippedBy = servers => new Set(servers.flatMap(serv => serv.modules.map(mdl => mdl.rawModule.artifact?.path)))
                const left = await changeMods(async () => {
                    await DropinModUtil.bringOver(
                        { dir: source.dir, fabric: fs.existsSync(path.join(source.dir, 'config', 'iris.properties')), shipped: shippedBy(dist.servers) },
                        { dir: path.join(ConfigManager.getInstanceDirectory(), target.rawServer.id), fabric: CustomVersions.usesIris(target), shipped: shippedBy([target]) },
                        packs
                    )
                    return mods.length ? bringMods(mods, from, target, text => {
                        if(!replaced) document.getElementById('overlayDesc').textContent = text
                    }) : []
                })
                if(left.length === 0) return finish('copied')
                tell(Lang.queryJS('landing.bringOverLeft', { target: target.rawServer.name }), { tone: 'warning', items: left },
                    { heading: Lang.queryJS('landing.bringOverLeftTitle'), answer: 'copied' })
            } catch(err) {
                loggerLanding.error('Could not bring over the older version', err)
                tell(failed, { tone: 'error', detail: ERRORS[err.code] ? errorText(err) : err.message.split(',')[0] })
            }
        })
        // Escape clicks this button from script. That closes the question without deciding it.
        setDismissHandler(e => finish(e.isTrusted && 'declined'))
        toggleOverlay(true, true)
    })
}

async function startGame() {
    const dist = await DistroAPI.getDistribution()
    const server = dist.getServerById(ConfigManager.getSelectedServer())
    // A version downloaded ahead of time may still be writing these files.
    if(pendingChanges){
        setLaunchDetails(modText('finishing'))
        toggleLaunchArea(true)
        setLaunchWaiting()
        if(launch_cancel_button) launch_cancel_button.style.display = 'none'
        await modChanges
    }
    if(!await offerBringOver(dist, server)){
        toggleLaunchArea(false)
        return
    }
    const jExe = ConfigManager.getJavaExecutable(ConfigManager.getSelectedServer())
    if(jExe == null){
        await asyncSystemScan(server.effectiveJavaOptions)
    } else {

        setLaunchDetails(Lang.queryJS('landing.pleaseWait'))
        toggleLaunchArea(true)
        setLaunchPercentage(0, 100)
        setLaunchWaiting()

        const details = await JavaRuntime.validate(ensureJavaDirIsRoot(jExe), server.effectiveJavaOptions)
        if(details != null){
            loggerLanding.info('Jvm Details', details)
            await dlAsync()

        } else {
            await asyncSystemScan(server.effectiveJavaOptions)
        }
    }
}

// Bind settings button
document.getElementById('settingsMediaButton').onclick = async e => {
    if (!document.getElementById('settingsMediaButton').disabled) {
        await prepareSettings()
        switchView(getCurrentView(), VIEWS.settings)
    }
}

// Bind the shortcuts that open a settings tab
const landingTabShortcuts = document.querySelectorAll('.landingShortcut[data-tab]')
landingTabShortcuts.forEach(button => button.onclick = async () => {
    await prepareSettings()
    switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
        settingsNavItemListener(document.getElementById(button.dataset.tab), false)
    })
})

// Bind launch cancel button
if(launch_cancel_button){
    launch_cancel_button.onclick = () => {
        if(window.currentFullRepairModule) {
            // Stop the repair module process
            window.currentFullRepairModule.destroyReceiver()
            window.currentFullRepairModule = null
        }
        // Reset UI
        toggleLaunchArea(false)
        remote.getCurrentWindow().setProgressBar(-1)
        loggerLanding.info('Launch sequence cancelled by user.')
    }
}

// Bind avatar overlay button.
document.getElementById('avatarOverlay').onclick = async e => {
    if (!document.getElementById('avatarOverlay').disabled) {
        await prepareSettings()
        switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
            settingsNavItemListener(document.getElementById('settingsNavAccount'), false)
        })
    }
}

user_text.onclick = async e => {
    if (!user_text.disabled) {
        prepareAccountSelectionList()
        bindOverlayKeys(true, 'accountSelectContent', true)
        setDismissHandler(() => {
            toggleOverlay(false)
        })
        toggleOverlay(true, true, 'accountSelectContent')
    }
}

// Bind selected account
function updateSelectedAccount(authUser){
    let username = Lang.queryJS('landing.noAccount')
    if(authUser != null){
        if(authUser.displayName != null){
            username = authUser.displayName
        }
        if (authUser.type == "playclan") {
            if(authUser.uuid != null){
                document.getElementById('avatarContainer').style.backgroundImage = `url('https://playclan.net/skin/resources/server/skinRender.php?format=png&headOnly=false&vr=-25&hr=45&displayHair=true&user=${authUser.displayName}&time=${Date.now()}')`
            }
        } else {
            if(authUser.uuid != null){
                document.getElementById('avatarContainer').style.backgroundImage = `url('https://mc-heads.net/body/${AuthManager.pictureId(authUser)}/right')`
            }
        }
        const type = authUser.type == "playclan" ? "PlayClan" : "Microsoft"
        user_text.innerHTML = ConfigManager.showAccountType() ? username + "\n(" + type + ")" : username
    } else {
        user_text.innerHTML = username
    }
}
updateSelectedAccount(ConfigManager.getSelectedAccount())

// Bind selected server
function updateSelectedServer(serv){
    if(getCurrentView() === VIEWS.settings){
        fullSettingsSave()
    }
    ConfigManager.setSelectedServer(serv != null ? serv.rawServer.id : null)
    ConfigManager.save()
    // Settings of a version have nothing to show without one.
    document.body.toggleAttribute('data-no-version', serv == null)
    if(serv == null && document.querySelector('.settingsNavItem.needsVersion[selected]')){
        settingsNavItemListener(document.getElementById('settingsNavAccount'), false)
    }
    checkForBadge(serv)
    server_selection_button.innerHTML = '\u2022 ' + (serv != null ? serv.rawServer.name + (serv.rawServer.mainServer || serv.rawServer.custom ? '' : ' <span class="warning">(!)</span>') : Lang.queryJS('landing.noServer'))
    if(getCurrentView() === VIEWS.settings){
        animateSettingsTabRefresh()
    }
    setLaunchEnabled(serv != null)
    drawContinue()
}
// Real text is set in uibinder.js on distributionIndexDone.
server_selection_button.innerHTML = '\u2022 ' + Lang.queryJS('landing.loading')
server_selection_button.onclick = async e => {
    e.target.blur()
    await toggleServerSelection(true)
}

// Update PlayClan Status Color
const refreshPlayClanStatus = async function(){
    if(!FEATURES.serverStatus) return
    loggerLanding.info('Refreshing PlayClan Statuses..')

    let tooltipEssentialHTML = ''
    
    let statuses

    await fetch('https://api.playclan.net/kliens/status').then(response => {
        if(response.ok) {
            AuthManager.isAPIUnavailable = false
        } else {
            AuthManager.isAPIUnavailable = true
        }
        return response.json()
    }).then(data => {
        statuses = data
    }).catch(err => {
        AuthManager.isAPIUnavailable = true
        console.log(err)
        statuses = []
    })
    
    if(!statuses) statuses = []

    if(AuthManager.isAPIUnavailable) {
        status = 'red'
        tooltipEssentialHTML += `<div class="mojangStatusContainer">
            <span class="mojangStatusIcon" style="color: ${MojangRestAPI.statusToHex("red")};">&#8226;</span>
            <span class="mojangStatusName">API</span>
            <span class="mojangStatusPlayers">Offline</span>
        </div>`
        tooltipEssentialHTML += `<div class="mojangStatusContainer" style="justify-content: center;">
            <a href="#" data-playclan-status-link style="color: #ff4d4d; text-decoration: none; user-select: none; cursor: pointer;">status.playclan.hu</a>
        </div>`
    }
    
    // Ping all servers at once so offline ones don't add up their timeouts.
    // Array.from tolerates an API error object in place of the list.
    const pings = await Promise.all(Array.from(statuses, async service => {
        try {
            const response = await getServerStatus(47, service.ip, service.port)
            if (response.players.max != 0) {
                return { service, isOnline: true, players: (response.players.online ?? 0) + '/' + (response.players.max ?? 0) }
            }
        } catch (err) {
            loggerLanding.warn('Unable to refresh server status, assuming offline.')
            loggerLanding.debug(err)
        }
        return { service, isOnline: false, players: 'Offline' }
    }))

    // Green when any server answers, grey when there is nothing to judge, otherwise red.
    let status = pings.some(ping => ping.isOnline) ? 'green'
        : pings.every(ping => ping.service.status === 'grey') ? 'grey' : 'red'

    for(const { service, isOnline, players } of pings){

        tooltipEssentialHTML += `<div class="mojangStatusContainer">
            <span class="mojangStatusIcon" style="color: ${MojangRestAPI.statusToHex(isOnline ? "green" : "red")};">&#8226;</span>
            <span class="mojangStatusName">${service.name ?? "..."}</span>
            <span class="mojangStatusPlayers">${players}</span>
        </div>`
    }

    // Force red if API is offline
    if(AuthManager.isAPIUnavailable){
        status = 'red'
    }

    setOfflineNotice(AuthManager.isAPIUnavailable)
    
    document.getElementById('mojangStatusEssentialContainer').innerHTML = tooltipEssentialHTML
    document.getElementById('mojang_status_icon').style.color = MojangRestAPI.statusToHex(status)
}

const refreshServerStatus = async (fade = false) => {
    if(!FEATURES.serverStatus) return
    loggerLanding.info('Refreshing Server Status')
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())

    let pLabel = Lang.queryJS('landing.server')
    let pVal = Lang.queryJS('landing.offline')

    try {

        const servStat = await getServerStatus(47, serv.hostname, serv.port)
        //console.log(servStat)
        pLabel = Lang.queryJS('landing.players')
        pVal = servStat.players.online + '/' + servStat.players.max

    } catch (err) {
        loggerLanding.warn('Unable to refresh server status, assuming offline.')
        loggerLanding.debug(err)
    }
    if(fade){
        $('#server_status_wrapper').fadeOut(250, () => {
            document.getElementById('landingPlayerLabel').innerHTML = pLabel
            document.getElementById('player_count').innerHTML = pVal
            $('#server_status_wrapper').fadeIn(500)
        })
    } else {
        document.getElementById('landingPlayerLabel').innerHTML = pLabel
        document.getElementById('player_count').innerHTML = pVal
    }
    
}

//refreshMojangStatuses()
refreshPlayClanStatus()
// Server Status is refreshed in uibinder.js on distributionIndexDone.

// Refresh statuses every hour. The status page itself refreshes every day so...
//let mojangStatusListener = setInterval(() => refreshMojangStatuses(true), 60*60*1000)
// Set refresh rate to once every 30 seconds.
let serverStatusListener = setInterval(() => refreshServerStatus(true), 30000)
// Set refresh rate to once every 30 seconds.
let playclanStatusListener = setInterval(() => refreshPlayClanStatus(true), 30000)

function setOfflineNotice(visible){
    const notice = document.getElementById('apiOfflineOverlay')
    notice.style.opacity = visible ? '1' : '0'
    notice.style.transform = visible ? 'translateY(0)' : 'translateY(100%)'
    notice.style.pointerEvents = visible ? 'auto' : 'none'
}

const savedListNotice = document.getElementById('savedListNotice')

/** Says that the versions come from the copy on this computer, while they do. */
function showSavedListNotice(text = 'savedList'){
    savedListNotice.hidden = !DistroAPI.savedInUse
    document.getElementById('savedListText').textContent = Lang.queryJS(`landing.${text}`)
}

document.getElementById('savedListClose').onclick = () => savedListNotice.hidden = true
document.getElementById('savedListRetry').onclick = async e => {
    const button = e.currentTarget
    button.disabled = true
    document.getElementById('savedListText').textContent = Lang.queryJS('landing.savedListRetrying')
    try {
        // A server that is down answers at once, which would look as if the button did nothing.
        const [distro] = await Promise.all([DistroAPI.refreshDistributionOrFallback(), new Promise(resolve => setTimeout(resolve, 600))])
        onDistroRefresh(distro)
        // An earlier launch without the server may have left its notice.
        if(!DistroAPI.remoteUnavailable){
            AuthManager.isAPIUnavailable = false
            setOfflineNotice(false)
        }
    } catch(err) {
        loggerLanding.error('Could not refresh the version list', err)
    }
    button.disabled = false
    showSavedListNotice('savedListStill')
}

// Exit codes and signals that mean someone stopped the game, not that it crashed.
const STOPPED_EXITS = [0, 130, 137, 143, 'SIGINT', 'SIGKILL', 'SIGTERM']

// How much of what the game printed is kept, in characters.
const OUTPUT_KEPT = 200000

/**
 * Tell the player the game crashed, with its last output in a file they can open or share.
 *
 * @param {Object} serv The version that ran.
 * @param {string|number} reason The exit code or signal.
 * @param {string} output The end of what the game printed.
 * @param {Object|null} target What the launch was asked to open, see requestLaunch.
 */
async function showGameCrash(serv, reason, output, target){
    const serverId = serv.rawServer.id
    const logFile = path.join(ConfigManager.getInstanceDirectory(), serverId, 'logs', 'launcher-crash.log')
    try {
        fs.mkdirSync(path.dirname(logFile), { recursive: true })
        fs.writeFileSync(logFile, output)
    } catch(err) {
        loggerLanding.warn('Unable to save the game output.', err)
    }
    const showLog = () => shell.showItemInFolder(logFile)
    const share = output.trim() ? {
        label: Lang.queryJS('landing.shareLog'),
        run: () => askShareLog(output, logFile, () => showGameCrash(serv, reason, output, target))
    } : null
    const cause = CrashHelp.diagnose(output)
    let message = Lang.queryJS('landing.crashContent', { 'code': reason })
    if(target?.withoutMods) message += `<br><br>${Lang.queryJS('landing.crashWithoutMods')}`
    else if(!cause || cause.kind === 'mods'){
        const crash = await modsAtCrash(serv, output)
        if(crash){
            const why = crash.suspect ? 'crashSuspect' : cause && 'crash_mods'
            if(why) message += `<br><br>${Lang.queryJS(`landing.${why}`)}`
            return offerSafeStart({ ...crash, message, showLog, share, target })
        }
    }
    if(cause) message += `<br><br>${Lang.queryJS(`landing.crash_${cause.kind}`)}`
    // With a fix to offer, the log moves to the second button.
    setOverlayContent(
        Lang.queryJS('landing.crashTitle'),
        message,
        Lang.queryJS(cause?.tab ? `landing.crashFix_${cause.kind}` : 'landing.crashShowLog'),
        cause?.tab ? Lang.queryJS('landing.crashShowLog') : undefined
    )
    setOverlayExtras({ tone: 'error', other: share })
    setOverlayHandler(async () => {
        toggleOverlay(false)
        if(cause?.tab) await openSettingsTab(cause.tab)
        else showLog()
    })
    // Escape clicks this button from script, and should only close.
    setDismissHandler(e => {
        if(cause?.tab && e.isTrusted) showLog()
        toggleOverlay(false)
    })
    toggleOverlay(true, true)
}

/** The mod the crash points to, if any. Null for a game that ran without mods, or when they cannot be read. */
async function modsAtCrash(serv, output){
    try {
        const ctx = modContext(serv)
        const mods = readInventory(ctx).filter(item => item.enabled && item.exists && !item.unused)
        return mods.length ? { ctx, suspect: await CrashHelp.findSuspect(output, await withMetadata(mods)) } : null
    } catch(err) {
        // The crash itself must still be shown.
        loggerLanding.warn('Could not look for the mod that crashed', err)
        return null
    }
}

/** The crash of a game with mods. The player can act on the suspected mod or start once without any. */
function offerSafeStart({ ctx, message, showLog, share, target, suspect }){
    const name = suspect && (suspect.meta?.name ?? suspect.name)
    const choice = (value, label, detail = '') => ({ value, label, detail: detail && Lang.queryJS(`landing.${detail}`) })
    const choices = [
        suspect?.updated && choice('revert', modText('fix_revert', { name }), 'crashRevertDetail'),
        suspect && !suspect.required && choice('disable', modText('fix_disable', { name }), 'crashDisableDetail'),
        choice('safe', Lang.queryJS('landing.crashSafe'), 'crashSafeDetail'),
        choice('mods', Lang.queryJS('landing.crashFix_mods'))
    ].filter(Boolean)
    setOverlayContent(
        Lang.queryJS('landing.crashTitle'),
        message,
        Lang.queryJS('landing.crashContinue'),
        Lang.queryJS('landing.crashShowLog'))
    setOverlayExtras({
        tone: 'error',
        // The choices name it too, unless it is a mod that has to stay on.
        items: suspect?.required && !suspect.updated ? [[Lang.queryJS('landing.crashSuspectLabel'), name]] : [],
        choices,
        other: share,
        // Without a suspect nothing is picked that would start the game.
        chosen: suspect ? choices[0].value : 'mods'
    })
    setOverlayHandler(async () => {
        const chosen = overlayChoice()
        toggleOverlay(false)
        const serverId = ctx.serv.rawServer.id
        if(serverId !== ConfigManager.getSelectedServer()) updateSelectedServer(ctx.serv)
        if(chosen === 'mods') return openSettingsTab('settingsTabMods')
        // Leaving the settings saves them, so that comes before the change.
        if(getCurrentView() === VIEWS.settings && !await leaveSettings()) return
        if(chosen === 'safe') return requestLaunch({ withoutMods: true })
        if(refuseWhileRunning(ctx)) return
        try {
            await changeMods(async () => {
                if(chosen === 'revert') ModStore.revert(ctx.instanceDir, [suspect.key])
                else await setModEnabled(ctx, suspect, false)
            })
        } catch(err) {
            loggerLanding.error('Could not change the mod', err)
            return modDialog(modText('errorTitle'), modText('errorOther'))
        }
        requestLaunch(target)
    })
    // Escape clicks this button from script, and should only close.
    setDismissHandler(e => {
        if(e.isTrusted) showLog()
        toggleOverlay(false)
    })
    toggleOverlay(true, true)
}

/**
 * Asks before the log of a crash goes on the internet, and puts it there.
 *
 * @param {string} output What the game printed.
 * @param {string} logFile Where that is saved.
 * @param {Function} back Shows the crash again.
 */
function askShareLog(output, logFile, back){
    const text = (key, values) => Lang.queryJS(`landing.${key}`, values)
    const computer = os.hostname()
    const log = LogShare.clean(output, {
        words: [
            ...Object.values(ConfigManager.getAuthAccounts()).flatMap(account => [account.displayName, account.username, account.uuid]),
            computer,
            // Without .local. A plain one like Mac says nothing about its owner.
            /[-\d]/.test(computer) ? computer.split('.')[0] : null
        ],
        folders: { '<home>': os.homedir(), '<launcher>': ConfigManager.getDataDirectory() }
    })
    const upload = async () => {
        setOverlayContent(text('shareTitle'), text('shareUploading'), '', '')
        setOverlayExtras({ busy: true })
        try {
            const url = await LogShare.upload(log, { userAgent })
            // The page's own clipboard refuses while another window is in front.
            remote.clipboard.writeText(url)
            setOverlayContent(text('shareTitle'), text('shareDone'), Lang.queryJS('settings.ok'))
            setOverlayExtras({ tone: 'success', items: [[text('shareLink'), url]], other: { label: text('shareOpen'), run: () => shell.openExternal(url) } })
            setOverlayHandler(back)
            toggleOverlay(true)
        } catch(err) {
            loggerLanding.error('Could not share the log', err)
            setOverlayContent(text('shareTitle'), text('shareFailed'), text('shareRetry'), text('cancel'))
            setOverlayExtras({ tone: 'error', detail: err.message })
            setOverlayHandler(upload)
            setDismissHandler(back)
            toggleOverlay(true, true)
        }
    }
    setOverlayContent(text('shareTitle'), text('shareContent'), text('shareUpload'), text('cancel'))
    setOverlayExtras({
        other: {
            label: text('shareView'),
            run: async () => {
                const file = path.join(path.dirname(logFile), 'launcher-crash-shared.log')
                try {
                    await fs.promises.writeFile(file, log)
                    // Not every computer has a program for log files.
                    if(await shell.openPath(file)) shell.showItemInFolder(file)
                } catch(err) {
                    loggerLanding.error('Could not show the cleaned log', err)
                }
            }
        }
    })
    setOverlayHandler(upload)
    setDismissHandler(back)
    toggleOverlay(true, true)
}

async function openSettingsTab(tabId){
    const show = () => settingsNavItemListener(document.querySelector(`.settingsNavItem[rSc="${tabId}"]`), false)
    if(getCurrentView() === VIEWS.settings) return show()
    await prepareSettings()
    switchView(getCurrentView(), VIEWS.settings, 500, 500, show)
}

/**
 * Shows an error overlay, toggles off the launch area.
 * 
 * @param {string} title The overlay title.
 * @param {string} desc The overlay description.
 */
function showLaunchFailure(title, desc, detail = ''){
    setOverlayContent(
        title,
        desc,
        'Ok'
    )
    setOverlayExtras({ tone: 'error', detail })
    setOverlayHandler(null)
    toggleOverlay(true)
    toggleLaunchArea(false)
    remote.getCurrentWindow().setProgressBar(-1)
}

/* System (Java) Scan */

/**
 * Asynchronously scan the system for valid Java installations.
 * 
 * @param {boolean} launchAfter Whether we should begin to launch after scanning. 
 */
async function asyncSystemScan(effectiveJavaOptions, launchAfter = true){

    setLaunchDetails(Lang.queryJS('landing.checkingJava'))
    toggleLaunchArea(true)
    setLaunchPercentage(0, 100)
    setLaunchWaiting()

    // No Intel Java runs without Rosetta, so neither looking nor downloading would help.
    if(effectiveJavaOptions.intel && !await JavaRuntime.hasRosetta()){
        showLaunchFailure(Lang.queryJS('landing.rosettaTitle'), Lang.queryJS('landing.rosettaContent'))
        return
    }

    const jvmDetails = await JavaRuntime.discover(ConfigManager.getDataDirectory(), effectiveJavaOptions)

    if(jvmDetails == null) {
        // If the result is null, no valid Java installation was found.
        // Show this information to the user.
        setOverlayContent(
            Lang.queryJS('landing.javaNotFoundTitle'),
            Lang.queryJS('landing.javaNotFoundContent1') + ' ' + effectiveJavaOptions.suggestedMajor + ' ' + Lang.queryJS('landing.javaNotFoundContent2'),
            Lang.queryJS('landing.javaNotFoundButton'),
            Lang.queryJS('landing.javaNotFoundButtonAlt')
        )
        setOverlayHandler(async () => {
            setLaunchDetails(Lang.queryJS('landing.downloadJava'))
            toggleOverlay(false)
            
            try {
                await downloadJava(effectiveJavaOptions, launchAfter)
            } catch(err) {
                loggerLanding.error('Unhandled error in Java Download', err)
                showLaunchFailure(Lang.queryJS('landing.errorJavaTitle'), Lang.queryJS('landing.errorConsole'))
            }
        })
        setDismissHandler(() => {
            $('#overlayContent').fadeOut(250, () => {
                //$('#overlayDismiss').toggle(false)
                setOverlayContent(
                    Lang.queryJS('landing.javaManualTitle'),
                    Lang.queryJS('landing.javaManualContent1') + ' ' + effectiveJavaOptions.suggestedMajor + ` (${JavaRuntime.arch(effectiveJavaOptions)}) ` + Lang.queryJS('landing.javaManualContent2'),
                    Lang.queryJS('landing.javaManualButton'),
                    Lang.queryJS('landing.javaManualButtonAlt')
                )
                setOverlayHandler(() => {
                    toggleLaunchArea(false)
                    toggleOverlay(false)
                })
                setDismissHandler(() => {
                    toggleOverlay(false, true)

                    asyncSystemScan(effectiveJavaOptions, launchAfter).catch(showLaunchError)
                })
                $('#overlayContent').fadeIn(250)
            })
        })
        toggleOverlay(true, true)
    } else {
        // Java installation found, use this to launch the game.
        const javaExec = javaExecFromRoot(jvmDetails.path)
        ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), javaExec)
        ConfigManager.save()

        // We need to make sure that the updated value is on the settings UI.
        // Just incase the settings UI is already open.
        settingsJavaExecVal.value = javaExec
        await populateJavaExecDetails(settingsJavaExecVal.value)

        // TODO Callback hell, refactor
        // TODO Move this out, separate concerns.
        if(launchAfter){
            await dlAsync()
        }
    }

}

async function downloadJava(effectiveJavaOptions, launchAfter = true) {

    // TODO Error handling.
    // asset can be null.
    const asset = await JavaRuntime.latest(ConfigManager.getDataDirectory(), effectiveJavaOptions)

    if(asset == null) {
        throw new Error('Failed to find OpenJDK distribution.')
    }

    let received = 0
    await patiently(() => downloadFile(asset.url, asset.path, ({ transferred }) => {
        received = transferred
        setDownloadPercentage(Math.trunc((transferred/asset.size)*100))
    }))
    setDownloadPercentage(100)

    if(received != asset.size) {
        loggerLanding.warn(`Java Download: Expected ${asset.size} bytes but received ${received}`)
        if(!await validateLocalFile(asset.path, asset.algo, asset.hash)) {
            loggerLanding.error(`Hashes do not match, ${asset.id} may be corrupted.`)
            // Don't know how this could happen, but report it.
            throw new Error('Downloaded JDK has bad hash, file may be corrupted.')
        }
    }

    // Extract
    // Show installing progress bar.
    remote.getCurrentWindow().setProgressBar(2)

    // Wait for extration to complete.
    setLaunchDetails(Lang.queryJS('landing.extractingJava'))
    setLaunchWaiting()

    let newJavaExec
    try {
        newJavaExec = await extractJdk(asset.path)
    } finally {
        // Extraction is over, remove the loading from the OS progress bar.
        remote.getCurrentWindow().setProgressBar(-1)
    }

    // Extraction completed successfully.
    ConfigManager.setJavaExecutable(ConfigManager.getSelectedServer(), newJavaExec)
    ConfigManager.save()

    setLaunchDetails(Lang.queryJS('landing.javaComplete'))

    // TODO Callback hell
    // Refactor the launch functions
    await asyncSystemScan(effectiveJavaOptions, launchAfter).catch(showLaunchError)

}

// Keep reference to Minecraft Process
let proc
// Is DiscordRPC enabled
let hasRPC = false
// Joined server regex
// Change this if your server uses something different.
const GAME_JOINED_REGEX = /\[.+\]: Hardware information/
const DISCONNECTED_REGEX = /\[.+\]: Disconnected from server/
// A game without a mod loader announces none. Old ones write it inside XML, so no line start.
const VANILLA_LAUNCH_REGEX = /Setting user: /
const GAME_LAUNCH_REGEX = /^\[.+\]: (?:MinecraftForge .+ Initialized|ModLauncher .+ starting: .+|Loading Minecraft .+ with Fabric Loader .+)$/
const WEB_SERVER_PORT = /\[.+\]: Web server started on port \d+/
const MIN_LINGER = 5000

/**
 * Rejects when a file repair fails. On macOS the helios-core receiver crashes while it
 * reports its own error (fsync on a pipe), so it neither answers nor exits. Its log is
 * the only sign. An exit we caused ourselves, such as a cancel, is not a failure.
 */
function repairFailure(child){
    const failed = new Promise((_, reject) => {
        child.on('error', reject)
        child.on('exit', code => { if(code) reject(new Error(`File repair exited with code ${code}.`)) })
        let log = '', failing = false
        child.stdout?.on('data', data => {
            log = (log + data).slice(-4000)
            if(!failing && log.includes('Error During Receiver Operation')){
                failing = true
                // The details, which name a network error and the reason to show, follow the first line.
                setTimeout(() => reject(Object.assign(new Error(log), { displayable: PatientRepair.reason(log) })), 500)
            }
        })
    })
    failed.catch(() => {})
    return failed
}

/**
 * End the helper process of a file repair. One that already closed its channel must not be
 * told again, that raises an error which would open a dialog of its own.
 */
function stopRepair(repair){
    if(repair.childProcess?.connected) repair.destroyReceiver()
    if(window.currentFullRepairModule === repair) window.currentFullRepairModule = null
    remote.getCurrentWindow().setProgressBar(-1)
}

/** What this start loads, to tell whether that changed since the last one. */
function setupOf(serv, loaderId, withoutMods){
    if(withoutMods) return [serv.rawServer.minecraftVersion, loaderId]
    const ctx = modContext(serv)
    const mods = readInventory(ctx)
        // This one is left out of offline starts, which is no change of the player's mods.
        .filter(item => item.enabled && item.exists && !item.unused && !/keeptheresourcepack/i.test(item.path))
        .map(item => `${path.basename(item.path)} ${fs.statSync(item.path).size}`)
    return [ctx.gameVersion, loaderId, serv.rawServer.loaderVersion ?? ctx.environment.fabricloader ?? '', ...mods.sort()]
}

/**
 * Back up the worlds when this start would open them with other mods or another loader than the last one.
 *
 * @returns {Promise<boolean>} False when that failed and the player would rather not start.
 */
async function backupBeforeStart(serv, loaderId, withoutMods){
    const instanceDir = path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id)
    // An open world would be copied half-written. The next start sees the change too.
    if(DropinModUtil.isGameAlive(instanceDir)) return true
    let setup
    try {
        setup = setupOf(serv, loaderId, withoutMods)
        if(ConfigManager.getAutoBackup() && await DropinModUtil.needsBackup(instanceDir, setup)){
            setLaunchDetails(Lang.queryJS('landing.backingUp'))
            await changeMods(() => DropinModUtil.autoBackupWorlds(instanceDir))
        }
        DropinModUtil.recordSetup(instanceDir, setup)
        return true
    } catch(err) {
        loggerLanding.error('Could not back up the worlds', err)
        return new Promise(resolve => {
            const answer = start => {
                setOverlayReplacedHandler(null)
                toggleOverlay(false)
                // Decided for these mods, so the next start does not ask again.
                try {
                    if(start && setup) DropinModUtil.recordSetup(instanceDir, setup)
                } catch(err) {
                    loggerLanding.warn('Could not note the mods of this start', err)
                }
                resolve(start)
            }
            const { space } = err
            setOverlayContent(Lang.queryJS('landing.backupFailedTitle'), Lang.queryJS(space ? 'landing.backupNoSpace' : 'landing.backupFailedContent'),
                Lang.queryJS('landing.launchAnyway'), Lang.queryJS('landing.cancel'))
            setOverlayExtras(space ? {
                tone: 'warning',
                items: [[Lang.queryJS('landing.backupSpaceNeeded'), fileSize(space.needed)], [Lang.queryJS('landing.backupSpaceFree'), fileSize(space.free)]]
            } : { tone: 'warning', detail: err.message.split(',')[0] })
            setOverlayReplacedHandler(() => resolve(false))
            setOverlayHandler(() => answer(true))
            setDismissHandler(() => answer(false))
            toggleOverlay(true, true)
        })
    }
}

async function dlAsync(login = true) {

    // Login parameter is temporary for debug purposes. Allows testing the validation/downloads without
    // launching the game.

    const loggerLaunchSuite = LoggerUtil.getLogger('LaunchSuite')

    setLaunchDetails(Lang.queryJS('landing.loadingInfo'))

    let distro

    try {
        distro = await DistroAPI.refreshDistributionOrFallback()
        onDistroRefresh(distro)
        AuthManager.isAPIUnavailable = !!DistroAPI.remoteUnavailable
        setOfflineNotice(AuthManager.isAPIUnavailable)
        showSavedListNotice()
    } catch(err) {
        loggerLaunchSuite.error('Unable to refresh distribution index.', err)
        showLaunchFailure(Lang.queryJS('landing.fatal'), Lang.queryJS('landing.errorConsole'))
        return
    }

    const serv = distro.getServerById(ConfigManager.getSelectedServer())

    if(login) {
        if(ConfigManager.getSelectedAccount() == null){
            loggerLanding.error('You must be logged into an account.')
            // No account, temporary fix
            toggleLaunchArea(false)
            switchView(getCurrentView(), VIEWS.loginOptions)
            return
        }
    }

    setLaunchDetails(Lang.queryJS('landing.verifying'))
    toggleLaunchArea(true)
    setLaunchPercentage(0, 100)
    setLaunchWaiting()

    // The player's own version takes its files from Mojang, whatever the state of the distribution's host.
    const custom = Boolean(serv.rawServer.custom)
    const fullRepairModule = custom
        ? new CustomRepair(ConfigManager.getCommonDirectory(), serv.rawServer.minecraftVersion)
        : new PatientRepair(
            ConfigManager.getCommonDirectory(),
            ConfigManager.getInstanceDirectory(),
            ConfigManager.getLauncherDirectory(),
            ConfigManager.getSelectedServer(),
            DistroAPI.isDevMode()
        )

    // Store reference for cancellation
    window.currentFullRepairModule = fullRepairModule

    fullRepairModule.spawnReceiver()
    const repairFailed = repairFailure(fullRepairModule.childProcess)
    fullRepairModule.childProcess.on('message', ({ response }) => {
        if(response === 'serverBusy') setLaunchDetails(Lang.queryJS('landing.serverBusy'))
        else if(response === 'downloadProgress') setLaunchDetails(Lang.queryJS('landing.downloading'))
    })

    fullRepairModule.childProcess.on('error', (err) => {
        loggerLaunchSuite.error('Error during launch', err)
        showLaunchFailure(Lang.queryJS('landing.errorLaunch'), err.message || Lang.queryJS('landing.errorConsole'))
    })
    let isNetworkError = false
    fullRepairModule.childProcess.stderr.on('data', (data) => {
        const str = data.toString()
        if (str.includes('ECONNREFUSED') || str.includes('ETIMEDOUT') || str.includes('ENOTFOUND')) {
             isNetworkError = true
        }
    })

    fullRepairModule.childProcess.on('close', (code, _signal) => {
        if(code !== 0 && !AuthManager.isAPIUnavailable && !isNetworkError){
            loggerLaunchSuite.error(`Full Repair Module exited with code ${code}, assuming error.`)
            showLaunchFailure(Lang.queryJS('landing.errorLaunch'), Lang.queryJS('landing.errorConsole'))
        }
    })

    loggerLaunchSuite.info('Validating files.')
    setLaunchDetails(Lang.queryJS('landing.validating'))
    let invalidFileCount = 0
    try {
        invalidFileCount = await Promise.race([fullRepairModule.verifyFiles(percent => {
            setLaunchPercentage(percent)
        }), repairFailed])
        setLaunchPercentage(100)
    } catch (err) {
        loggerLaunchSuite.error('Error during file validation.')
        stopRepair(fullRepairModule)
        showLaunchFailure(Lang.queryJS('landing.errorValidate'), err.displayable || Lang.queryJS('landing.errorConsole'))
        return
    }
    

    if(invalidFileCount > 0) {
        
        // Skip download if offline
        if(AuthManager.isAPIUnavailable && !custom) {
            loggerLaunchSuite.warn('API is offline, skipping download of invalid files.')

            // Create empty provision for latestServerResourcePack.json to prevent game complaints
            try {
                const serverId = ConfigManager.getSelectedServer()
                const instanceDir = ConfigManager.getInstanceDirectory()
                const configPath = path.join(instanceDir, serverId, 'config')
                const targetFile = path.join(configPath, 'latestServerResourcePack.json')
                
                if(!fs.existsSync(configPath)){
                    fs.mkdirSync(configPath, { recursive: true })
                }
                
                fs.writeFileSync(targetFile, '{}')
                loggerLaunchSuite.info('Created empty latestServerResourcePack.json due to offline mode.')
                
            } catch(writeErr) {
                loggerLaunchSuite.warn('Failed to write empty latestServerResourcePack.json', writeErr)
            }
        } else {
            loggerLaunchSuite.info('Downloading files.')
            setLaunchDetails(Lang.queryJS('landing.downloading'))
            setLaunchPercentage(0)
            try {
                const downloadPromise = fullRepairModule.download(percent => {
                    setDownloadPercentage(percent)
                })
                const failurePromise = new Promise((resolve, reject) => {
                    // Monitor process exit
                    fullRepairModule.childProcess.once('close', (code) => {
                        if(code !== 0) {
                            reject(new Error('Child process exited with code ' + code)) 
                        }
                    })
                    // Monitor stderr for immediate network error detection
                    fullRepairModule.childProcess.stderr.on('data', (data) => {
                        const str = data.toString()
                        if (str.includes('ECONNREFUSED') || str.includes('ETIMEDOUT') || str.includes('ENOTFOUND')) {
                            isNetworkError = true
                            reject(new Error('Network error deteced: ' + str.substring(0, 100))) 
                        }
                    })
                })
                
                await Promise.race([downloadPromise, failurePromise, repairFailed])
                setDownloadPercentage(100)
            } catch(err) {
                loggerLaunchSuite.error('Error during file download.')
                const errStr = (err.stack ? err.stack : err).toString()
                if(!custom && (AuthManager.isAPIUnavailable || errStr.includes('ECONNREFUSED') || errStr.includes('ETIMEDOUT') || isNetworkError)) {
                    loggerLaunchSuite.warn('Download error ignored due to offline status/network error. Attempting to launch anyway.')
                    
                    // Show offline banner if not already visible
                    AuthManager.isAPIUnavailable = true // Force set to true
                    setOfflineNotice(true)
                    
                    // Re-enable launch area if it was mistakenly hidden by close handler race condition
                    toggleOverlay(false)
                    toggleLaunchArea(true)

                    // Create empty provision for latestServerResourcePack.json to prevent game complaints
                    try {
                        const serverId = ConfigManager.getSelectedServer()
                        const instanceDir = ConfigManager.getInstanceDirectory()
                        const configPath = path.join(instanceDir, serverId, 'config')
                        const targetFile = path.join(configPath, 'latestServerResourcePack.json')
                        
                        if(!fs.existsSync(configPath)){
                            fs.mkdirSync(configPath, { recursive: true })
                        }
                        
                        fs.writeFileSync(targetFile, '{}')
                        loggerLaunchSuite.info('Created empty latestServerResourcePack.json due to offline mode (recovery).')
                        
                    } catch(writeErr) {
                        loggerLaunchSuite.warn('Failed to write empty latestServerResourcePack.json', writeErr)
                    }

                } else {
                    stopRepair(fullRepairModule)
                    showLaunchFailure(Lang.queryJS('landing.errorDownload'), err.displayable || Lang.queryJS('landing.errorConsole'))
                    return
                }
            }
        }
    } else {
        loggerLaunchSuite.info('No invalid files, skipping download.')
    }

    stopRepair(fullRepairModule)

    // Ensure cancel button is hidden during finalization/launch
    if(launch_cancel_button) launch_cancel_button.style.display = 'none'

    setLaunchDetails(Lang.queryJS('landing.finalizing'))
    setLaunchWaiting()

    const mojangIndexProcessor = new MojangIndexProcessor(
        ConfigManager.getCommonDirectory(),
        serv.rawServer.minecraftVersion)
    const versionData = await mojangIndexProcessor.getVersionJson()
    // The loader of the player's own version. The builder starts whatever is installed here.
    let installerVersion
    const withoutMods = login && Boolean(joinTarget?.withoutMods)
    if(custom && !withoutMods && serv.rawServer.loader !== 'vanilla'){
        const { id, loader, loaderVersion: version, minecraftVersion: gameVersion } = serv.rawServer
        const commonDir = ConfigManager.getCommonDirectory()
        try {
            if(CustomVersions.usesInstaller(loader)){
                setLaunchDetails(Lang.queryJS('landing.installingLoader', { loader: CustomVersions.LOADERS[loader] }))
                installerVersion = await loaderClient(loader).ensure({ commonDir, gameVersion, version, java: ConfigManager.getJavaExecutable(id) })
                setLaunchDetails(Lang.queryJS('landing.finalizing'))
            } else {
                await loaderClient(loader).ensure({
                    instanceDir: path.join(ConfigManager.getInstanceDirectory(), id),
                    libraryDir: path.join(commonDir, 'libraries'),
                    gameVersion,
                    version
                })
            }
        } catch(err) {
            loggerLaunchSuite.error('Could not install the mod loader.', err)
            const known = err.code === 'installerMissing' ? Lang.queryJS('landing.installerMissing') : installerError(err)
            showLaunchFailure(Lang.queryJS('landing.errorDownload'), known ?? Lang.queryJS('landing.errorConsole'), known ? '' : err.message)
            return
        }
    }

    const modLoaderData = custom || withoutMods
        ? installerVersion ?? CustomVersions.vanillaLoader(versionData)
        : await new DistributionIndexProcessor(ConfigManager.getCommonDirectory(), distro, serv.rawServer.id).loadModLoaderVersionJson(serv)

    if(login) {
        const authUser = ConfigManager.getSelectedAccount()
        loggerLaunchSuite.info(`Sending selected account (${authUser.displayName}) to ProcessBuilder.`)

        if(AuthManager.isAPIUnavailable) {
            loggerLaunchSuite.info('Offline mode detected. Disabling "KeepTheResourcePack" mod to prevent crash.')
            if(serv.modules) {
                const originalCount = serv.modules.length;
                serv.modules = serv.modules.filter(m => {
                    const name = (m.rawModule.name || "").toLowerCase()
                    const id = (m.rawModule.id || "").toLowerCase()
                    // Check against potential naming conventions for the mod
                    return !name.includes('keeptheresourcepack') && !id.includes('keeptheresourcepack')
                })
                if(serv.modules.length < originalCount){
                    loggerLaunchSuite.info(`Successfully removed "KeepTheResourcePack" from mod list.`)
                }
            }
        }

        if(!withoutMods && !await checkModsBeforeLaunch(serv)){
            toggleLaunchArea(false)
            return
        }

        if(!await backupBeforeStart(serv, modLoaderData.id, withoutMods)){
            toggleLaunchArea(false)
            return
        }

        const target = joinTarget
        const instanceDir = path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id)
        // Still there when the launcher closed during a start without mods.
        if(!DropinModUtil.isGameAlive(instanceDir)) DropinModUtil.bringOptionsBack(instanceDir)
        if(withoutMods) DropinModUtil.setOptionsAside(instanceDir)

        let pb = withoutMods
            ? new ProcessBuilder(CustomVersions.withoutMods(serv), versionData, modLoaderData, authUser, remote.app.getVersion())
            : new ProcessBuilder(serv, versionData, modLoaderData, authUser, remote.app.getVersion(), target)
        setLaunchDetails(Lang.queryJS('landing.launching'))

        // const SERVER_JOINED_REGEX = /\[.+\]: \[CHAT\] [a-zA-Z0-9_]{1,16} joined the game/
        const SERVER_JOINED_REGEX = new RegExp(`Sikeres bejelentkez`)

        // Set when a dialog already says what went wrong.
        let errorExplained = false

        const onLoadComplete = () => {
            toggleLaunchArea(false)
            if(hasRPC){
                DiscordWrapper.updateDetails(Lang.queryJS('discord.loading')) 
                proc.stdout.on('data', gameStateChange)
            }
            proc.stdout.on('data', webServerPort)
            proc.stdout.removeListener('data', tempListener)
            proc.stderr.removeListener('data', gameErrorListener)
        }
        const start = Date.now()

        // Attach a temporary listener to the client output.
        // Will wait for a certain bit of text meaning that
        // the client application has started, and we can hide
        // the progress bar stuff.
        const tempListener = function(data){
            if((custom || withoutMods ? VANILLA_LAUNCH_REGEX : GAME_LAUNCH_REGEX).test(data.trim())){
                const diff = Date.now()-start
                if(diff < MIN_LINGER) {
                    setTimeout(onLoadComplete, MIN_LINGER-diff)
                } else {
                    onLoadComplete()
                }
            }
        }

        // Listener for Discord RPC.
        const gameStateChange = function(data){
            data = data.trim()
            if(SERVER_JOINED_REGEX.test(data)){
                DiscordWrapper.updateDetails(Lang.queryJS('discord.playing'))
            } else if(GAME_JOINED_REGEX.test(data) || DISCONNECTED_REGEX.test(data)){
                DiscordWrapper.updateDetails(Lang.queryJS('discord.inMainMenu'))
            }
                
        }

        const webServerPort = function(data){
            data = data.trim()
            if (WEB_SERVER_PORT.test(data)) {
                webPort = data.split('port ')[1]
            }
        }

        const gameErrorListener = function(data){
            data = data.trim()
            if(data.indexOf('Could not find or load main class net.minecraft.launchwrapper.Launch') > -1){
                loggerLaunchSuite.error('Game launch failed, LaunchWrapper was not downloaded properly.')
                errorExplained = true
                showLaunchFailure(Lang.queryJS('landing.errorLaunch'), Lang.queryJS('landing.errorLaunchWrapper'))
            }
            if (data.indexOf('Failed to load a library') > -1) {
                loggerLaunchSuite.error('Game launch failed, failed to load a library.')
                errorExplained = true
                setOverlayContent(
                    Lang.queryJS('landing.errorLaunch'),
                    Lang.queryJS('landing.errorLaunchLibrary1') + path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id) + Lang.queryJS('landing.errorLaunchLibrary2') + path.join(ConfigManager.getCommonDirectory()) + Lang.queryJS('landing.errorLaunchLibrary3'),
                    Lang.queryJS('landing.errorLaunchLibraryButton'),
                    Lang.queryJS('landing.errorLaunchLibraryButtonAlt')
                )
                setOverlayExtras({ tone: 'error' })
                setOverlayHandler(() => {
                    const p = path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id, 'config')
                    DropinModUtil.validateDir(p)
                    shell.openPath(p)
                    toggleOverlay(false, false)
                })
                setDismissHandler(() => {
                    const p = path.join(ConfigManager.getCommonDirectory(), 'libraries')
                    DropinModUtil.validateDir(p)
                    shell.openPath(p)
                    toggleOverlay(false, false)
                })
                toggleOverlay(true, true)
                toggleLaunchArea(false)
            }
        }

        // The PlayClan server has closed, so take it off the player's server list.
        if(!FEATURES.serverConnect) {
            try {
                ServerList.removePlayClanServers(path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id))
            } catch(err) {
                loggerLaunchSuite.warn('Failed to remove PlayClan from the server list', err)
            }
        }

        // A renewal during play changes the account, while the log holds the token of this launch.
        const launchToken = authUser.accessToken

        try {
            // Build Minecraft process.
            proc = pb.build()

            // Bind listeners to stdout.
            proc.stdout.on('data', tempListener)
            proc.stdout.on('data', gameErrorListener)

            // A Java that never starts writes no Minecraft log, so keep the last output ourselves.
            let gameOutput = ''
            const keepOutput = data => { gameOutput = (gameOutput + data).slice(-OUTPUT_KEPT) }
            proc.stdout.on('data', keepOutput)
            proc.stderr.on('data', keepOutput)

            setLaunchDetails(Lang.queryJS('landing.launched'))

            // Init Discord Hook
            if(distro.rawDistribution.discord && serv.rawServer.discord){
                DiscordWrapper.initRPC(distro.rawDistribution.discord, serv.rawServer.discord)
                hasRPC = true
            }
            if (ConfigManager.getAllowLauncherHide()) {
                ipcRenderer.send('hide-window')
                toggleLaunchArea(false)
            } else {
                setTimeout(() => {
                    toggleLaunchArea(false)
                }, 3000);
            }
            proc.on('close', (code, signal) => {
                loggerLaunchSuite.info('Shutting down Discord Rich Presence..')
                DiscordWrapper.shutdownRPC()
                hasRPC = false
                proc = null
                toggleLaunchArea(false)
                if (ConfigManager.getAllowLauncherHide()) {
                    ipcRenderer.send('show-window')
                }
                if(withoutMods){
                    try {
                        DropinModUtil.bringOptionsBack(instanceDir)
                    } catch(err) {
                        loggerLaunchSuite.warn('Could not put the options back, the next start tries again', err)
                    }
                }
                const reason = code ?? signal
                // The cut may have left the end of a token, which would not be recognised.
                if(gameOutput.length === OUTPUT_KEPT) gameOutput = gameOutput.slice(gameOutput.indexOf('\n') + 1)
                if(!errorExplained && !STOPPED_EXITS.includes(reason)){
                    showGameCrash(serv, reason, gameOutput.replaceAll(launchToken, '**********'), target)
                }
            })

        } catch(err) {

            loggerLaunchSuite.error('Error during launch', err)
            showLaunchFailure(Lang.queryJS('landing.errorLaunch'), Lang.queryJS('landing.errorConsole'))

        }
    }

}

/**
 * News Loading Functions
 */

// DOM Cache
const newsContent                   = document.getElementById('newsContent')
const newsArticleTitle              = document.getElementById('newsArticleTitle')
const newsArticleDate               = document.getElementById('newsArticleDate')
const newsArticleAuthor             = document.getElementById('newsArticleAuthor')
const newsArticleComments           = document.getElementById('newsArticleComments')
const newsNavigationStatus          = document.getElementById('newsNavigationStatus')
const newsArticleContentScrollable  = document.getElementById('newsArticleContentScrollable')

//Shop slide
let shopActive = false
let shopPage = "profil"
let selectedSkinFile = null
let magicTimer

// News slide caches.
let newsActive = false
let newsGlideCount = 0

// Events slide
let eventsActive = false
let isAnimating = false

/**
 * Show the news UI via a slide animation.
 * 
 * @param {boolean} up True to slide up, otherwise false. 
 */
// Matches --slide in launcher.css.
const SLIDE_MS = 1000

function slide_(up){
    const lCUpper = document.querySelector('#landingContainer > #upper')
    const lCLLeft = document.querySelector('#landingContainer > #lower > #left')
    const lCLCenter = document.querySelector('#landingContainer > #lower > #center')
    const lCLRight = document.querySelector('#landingContainer > #lower > #right')
    const newsBtn = document.querySelector('#landingContainer > #lower > #center #content')
    const landingContainer = document.getElementById('landingContainer')
    const newsContainer = document.querySelector('#landingContainer > #newsContainer')

    newsGlideCount++
    newsContainer.inert = !up

    if(up){
        lCUpper.style.top = '-200vh'
        lCLLeft.style.top = '-200vh'
        lCLCenter.style.top = '-200vh'
        lCLRight.style.top = '-200vh'
        newsBtn.style.top = '130vh'
        newsContainer.style.top = '0px'
        //date.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: 'numeric'})
        //landingContainer.style.background = 'rgba(29, 29, 29, 0.55)'
        landingContainer.style.background = 'rgba(0, 0, 0, 0.50)'
        setTimeout(() => {
            if(newsGlideCount === 1){
                lCLCenter.style.transition = 'none'
                newsBtn.style.transition = 'none'
            }
            newsGlideCount--
        }, SLIDE_MS)
    } else {
        setTimeout(() => {
            newsGlideCount--
        }, SLIDE_MS)
        landingContainer.style.background = null
        lCLCenter.style.transition = null
        newsBtn.style.transition = null
        newsContainer.style.top = '100%'
        lCUpper.style.top = '0px'
        lCLLeft.style.top = '0px'
        lCLCenter.style.top = '0px'
        lCLRight.style.top = '0px'
        newsBtn.style.top = '10px'
    }
}

function slideShop(down){
    const lCUpper = document.querySelector('#landingContainer > #upper')
    const lCLLeft = document.querySelector('#landingContainer > #lower > #left')
    const lCLCenter = document.querySelector('#landingContainer > #lower > #center')
    const lCLRight = document.querySelector('#landingContainer > #lower > #right')
    const shopBtn = document.querySelector('#landingContainer > #upper > .center_shop #content')
    const landingContainer = document.getElementById('landingContainer')
    const shopContainer = document.querySelector('#landingContainer > #shopContainer')
    const shopText = document.getElementById('shopButtonText')

    if(down){
        lCUpper.style.top = '+100vh'
        lCLLeft.style.top = '+100vh'
        lCLCenter.style.top = '+100vh'
        lCLRight.style.top = '+100vh'
        shopBtn.style.top = '-25vh'
        shopContainer.style.bottom = '0px'
        //date.toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: 'numeric'})
        //landingContainer.style.background = 'rgba(29, 29, 29, 0.55)'
        landingContainer.style.background = 'rgba(0, 0, 0, 0.50)'
        $('#shopButtonText').fadeOut(SLIDE_MS / 2, function() {
            $('#shopButtonText').text(Lang.queryJS('shop.close')).fadeIn(SLIDE_MS / 2)
        })
    } else {
        landingContainer.style.background = null
        lCLCenter.style.transition = null
        shopContainer.style.bottom = '100%'
        lCUpper.style.top = '0px'
        lCLLeft.style.top = '0px'
        lCLCenter.style.top = '0px'
        lCLRight.style.top = '0px'
        shopBtn.style.top = '10px'
        $('#shopButtonText').fadeOut(SLIDE_MS / 2, function() {
            $('#shopButtonText').text(Lang.queryJS('shop.open')).fadeIn(SLIDE_MS / 2)
        })
    }
}

async function digestMessage(str) {
    const msgUint8 = new TextEncoder().encode(str)
    const hashBuffer = await crypto.subtle.digest('SHA-1', msgUint8)
    const hashArray = Array.from(new Uint8Array(hashBuffer))
    const hashHex = hashArray
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    return hashHex
}

// POST the given form fields to the shop API as the selected account.
async function shopRequest(fields) {
    const formData = new FormData()
    for (const [name, value] of Object.entries(fields)) {
        formData.append(name, value)
    }
    const response = await fetch('https://playclan.net/shop/api', {
        method: 'POST',
        body: formData,
        headers: {
            'Authorization': `Bearer ${ConfigManager.getSelectedAccount().accessToken}`
        }
    })
    return response.json()
}

// Same, but failures are shown to the user and resolve to undefined.
function shopRequestOrAlert(fields) {
    return shopRequest(fields).catch(err => {
        console.log(err)
        showLaunchFailure(Lang.queryJS('shop.errorData'), Lang.queryJS('shop.errorConsole'))
    })
}

async function saveAppearance(setting, fields) {
    const callback = await shopRequestOrAlert({ type: 'update', data: setting, ...fields })
    if (callback.data.update.callback == 'success') {
        showLaunchFailure(Lang.queryJS('shop.updateAppearanceSuccess'), Lang.queryJS('shop.updateAppearanceSuccessDesc'))
    } else if (callback.data.update.callback == 'limit') {
        showLaunchFailure(Lang.queryJS('shop.updateAppearanceError'), Lang.queryJS('shop.updateAppearanceErrorCharDesc') + ' ' + callback.data.update.limit)
    } else {
        showLaunchFailure(Lang.queryJS('shop.updateAppearanceError'), Lang.queryJS('shop.updateAppearanceErrorCharDesc'))
    }
}

async function updateProtectedIp(ip, successHeader, errorHeader) {
    const data = await shopRequest({ type: 'update', data: 'ip', ip })
    if (data.data.update) {
        showLaunchFailure(Lang.queryJS(successHeader), Lang.queryJS('shop.ipProtSuccessDesc'))
    } else {
        showLaunchFailure(Lang.queryJS(errorHeader), Lang.queryJS('shop.ipProtErrorDesc'))
    }
}

function getPlaytimeHour(playtime) {
    return parseInt(playtime / 3600)
}

function getPlaytimeMinute(playtime) {
    return parseInt(playtime / 60 % 60)
}

async function loadShop(page) {
    const [data, friends, kinezetPermission] = await Promise.all([
        shopRequestOrAlert({ type: 'request', data: 'all' }),
        shopRequestOrAlert({ type: 'request', data: 'friends' }),
        shopRequestOrAlert({ type: 'request', data: 'permission', permission: 'playclan.kinezet' })
    ])
    const registerTime = new Date(data.data.request.create_date)
    const pad = value => String(value).padStart(2, '0')
    const register = `${registerTime.getFullYear()}-${pad(registerTime.getMonth() + 1)}-${pad(registerTime.getDate())} `
        + `${pad(registerTime.getHours())}:${pad(registerTime.getMinutes())}:${pad(registerTime.getSeconds())}`
    let shopHTML = `
    <div class="shopContent">
        <div class="shop">
            <div class="shopDiv" style="width: 20rem">
                <div class="shopHeader">
                    <span>${Lang.queryJS('shop.loggedInAs')}<br>${data.data.request.name}</span>
                    <img src="https://playclan.net/skin/resources/server/skinRender.php?format=png&headOnly=true&vr=-25&hr=45&displayHair=true&user=${data.data.request.name}&aa=true&time=${Date.now()}">
                    <svg fill="#e6e6e6" height="30px" width="30px" version="1.1" id="shopRefresh" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="-48.96 -48.96 587.56 587.56" xml:space="preserve" transform="rotate(180)" stroke="#e6e6e6"><g id="SVGRepo_bgCarrier" stroke-width="0"></g><g id="SVGRepo_tracerCarrier" stroke-linecap="round" stroke-linejoin="round" stroke="#CCCCCC" stroke-width="0.97929"></g><g id="SVGRepo_iconCarrier"> <g> <path d="M460.656,132.911c-58.7-122.1-212.2-166.5-331.8-104.1c-9.4,5.2-13.5,16.6-8.3,27c5.2,9.4,16.6,13.5,27,8.3 c99.9-52,227.4-14.9,276.7,86.3c65.4,134.3-19,236.7-87.4,274.6c-93.1,51.7-211.2,17.4-267.6-70.7l69.3,14.5 c10.4,2.1,21.8-4.2,23.9-15.6c2.1-10.4-4.2-21.8-15.6-23.9l-122.8-25c-20.6-2-25,16.6-23.9,22.9l15.6,123.8 c1,10.4,9.4,17.7,19.8,17.7c12.8,0,20.8-12.5,19.8-23.9l-6-50.5c57.4,70.8,170.3,131.2,307.4,68.2 C414.856,432.511,548.256,314.811,460.656,132.911z"></path> </g> </g></svg>
                </div>
                <hr>
                <h3>${Lang.queryJS('shop.accountInfo')}</h3>
                <p>${Lang.queryJS('shop.playtime')}: ${getPlaytimeHour(data.data.request.jatekido)} ${Lang.queryJS('shop.hour')} ${getPlaytimeMinute(data.data.request.jatekido)} ${Lang.queryJS('shop.minute')}</p>
                <p>${Lang.queryJS('shop.registration')}: ${register}</p>
                <p>${Lang.queryJS('shop.balance')}: ${data.data.request.playcoin} PlayCoin</p>
            </div>
            <div class="shopDiv" style="width: 20rem">
                <button type="button" class="shopMenu${page == 'profil' ? ' active' : ''}">${Lang.queryJS('shop.profile')}</button>
                <button type="button" class="shopMenu${page == 'beallitasok' ? ' active' : ''}">${Lang.queryJS('shop.settings')}</button>
                <button type="button" class="shopMenu${page == 'kinezet' ? ' active' : ''}">${Lang.queryJS('shop.appearance')}</button>
                <button type="button" class="shopMenu${page == 'playcoin' ? ' active' : ''}">${Lang.queryJS('shop.send')}</button>
            </div>
        </div>
        <div class="shop left">
            <div class="shopDiv" id="shop_profil" ${page == 'profil' ? '' : 'style="display: none"'}>
                <h2>${Lang.queryJS('shop.profile')}</h2>`
                let onlineFriends = 0
                for (let i = 0; i < friends.data.request.friends; i++) {
                    if (friends.data.request[i].online == 1) {
                        onlineFriends++
                    }
                }
                if (onlineFriends > 0) {
                    shopHTML += `<hr>
                    <h3>${Lang.queryJS('shop.profileFriends')}</h3>
                    <div class="shopPlayerList">`
                }
                for (let i = 0; i < friends.data.request.friends; i++) {
                    if (friends.data.request[i].online == 1) {
                        shopHTML += `<div class="shopPlayer">
                            <img src="https://playclan.net/shop/player_skin?nev=${friends.data.request[i].name}&time=${Date.now()}">
                            <div>
                                <h4>${friends.data.request[i].name}</h4>
                                <p>${Lang.queryJS('shop.profileOnline')}</p>
                                <p>${Lang.queryJS('shop.profileServer')}: ${friends.data.request[i].server}</p>
                                <p>${Lang.queryJS('shop.profilePlaytime')}: ${getPlaytimeHour(friends.data.request[i].playtime)} ${Lang.queryJS('shop.hour')} ${getPlaytimeMinute(friends.data.request[i].playtime)} ${Lang.queryJS('shop.minute')}</p>
                            </div>
                        </div>`
                    }
                }
                if (onlineFriends > 0) {
                    shopHTML += `</div>`
                }
                shopHTML += `
                <hr>
                <div class="shopUploadRow">
                    <div class="shopUploadColumn">
                        <h3>${Lang.queryJS('shop.skinHeader')}</h3>
                        <p>${Lang.queryJS('shop.skinDesc')}</p>
                        <button id="skinSelector">${Lang.queryJS('shop.skinSelect')}</button>
                        <button id="skinUpload">${Lang.queryJS('shop.skinUpload')}</button>
                    </div>
                    <div class="shopUploadColumn">
                        <img src="https://playclan.net/shop/player_skin?nev=${data.data.request.name}&format=skin3d&time=${Date.now()}" width="100px" height="200px">
                    </div>
                </div>
            </div>
            <div class="shopDiv" id="shop_beallitasok" ${page == 'beallitasok' ? '' : 'style="display: none"'}>
                <h2>${Lang.queryJS('shop.settings')}</h2>
                <hr>
                <h3>${Lang.queryJS('shop.ipProtHeader')}</h3>
                <p>${Lang.queryJS('shop.ipProtDesc')}</p>
                <div class="row">
                    <button class="shopButton" id="ipProtectionCurrent">${Lang.queryJS('shop.ipProtCurrent')}</button>
                    <button class="shopButton" id="ipProtectionOther">${Lang.queryJS('shop.ipProtOther')}</button>
                    <button class="shopButton" id="ipProtectionDelete">${Lang.queryJS('shop.ipProtDelete')}</button>
                </div>
                <div class="row" id="ipProtectionOtherRow" style="display: none">
                    <input type="text" class="shopInput" id="ipProtectionInput" placeholder="${Lang.queryJS('shop.ipAddress')}" maxlength="15" minlength="7">
                    <button class="shopButton" id="ipProtectionOtherSubmit">${Lang.queryJS('shop.ipSave')}</button>
                </div>
            </div>
            <div class="shopDiv" id="shop_kinezet" ${page == 'kinezet' ? '' : 'style="display: none"'}>
                <h2>${Lang.queryJS('shop.appearance')}</h2>
                <div class="shopDiv warning">
                    <p>${Lang.queryJS('shop.appearanceDesc')}</p>
                </div>
                <hr>`
                if (kinezetPermission.data.request) {
                    shopHTML += `<div class="row">
                    <div class="column shopDiv flexBasis">
                        <h3>${Lang.queryJS('shop.aRankHeader')}</h3>
                        <p>${Lang.queryJS('shop.aRankDesc')}</p>
                        <input class="shopInput" type="text" id="kinezetRangText" placeholder="${Lang.queryJS('shop.aRankHeader')}" value="${data.data.request.rang == null ? '' : data.data.request.rang}">
                        <div class="row">
                            <button class="shopButton" id="kinezetRangSubmit">${Lang.queryJS('shop.aRankHeader')} ${Lang.queryJS('shop.aUpdate')}</button>
                            <button class="shopButton" id="kinezetRangReset">${Lang.queryJS('shop.aRankHeader')} ${Lang.queryJS('shop.aRemove')}</button>
                        </div>
                    </div>
                    <div class="column shopDiv flexBasis">
                        <h3>${Lang.queryJS('shop.aPrefixSuffixHeader')}</h3>
                        <p>${Lang.queryJS('shop.aPrefixSuffixDesc')}</p>
                        <div id="render" class="ui container">
                            <div id="preview" class="ui">
                                <p id="kinezetPrefixSuffixOutput" class="render text-center" style="font-family: 'Minecraft'; font-weight: normal; font-style: normal; line-height: 1.5;"></p>
                            </div>
                        </div>
                        <div class="row noGap">
                            <input class="shopInput right" type="text" id="kinezetPrefixText" placeholder="${Lang.queryJS('shop.aPrefix')}" value="${data.data.request.prefix == null ? '' : data.data.request.prefix}">
                            <span class="shopInput center" style="padding: 8px">${data.data.request.name}</span>
                            <input class="shopInput" type="text" id="kinezetSuffixText" placeholder="${Lang.queryJS('shop.aSuffix')}" value="${data.data.request.suffix == null ? '' : data.data.request.suffix}">
                        </div>
                        <div class="row">
                            <button class="shopButton" id="kinezetPrefixSubmit">${Lang.queryJS('shop.aPrefixSuffixHeader')} ${Lang.queryJS('shop.aUpdate')}</button>
                            <button class="shopButton" id="kinezetPrefixReset">${Lang.queryJS('shop.aPrefixSuffixHeader')} ${Lang.queryJS('shop.aRemove')}</button>
                        </div>
                    </div>
                    <div class="column shopDiv flexBasis">
                        <h3>${Lang.queryJS('shop.aWelcomeMessageHeader')}</h3>
                        <p>${Lang.queryJS('shop.aWelcomeMessageDesc')}</p>
                        <div id="render" class="ui container">
                            <div id="preview" class="ui">
                                <p id="kinezetUdvozloUzenetOutput" class="render text-center" style="font-family: 'Minecraft'; font-weight: normal; font-style: normal; line-height: 1.5;"></p>
                            </div>
                        </div>
                        <div class="row noGap">
                            <input class="shopInput right" type="text" id="kinezetUdvozloUzenetElejeText" placeholder="${Lang.queryJS('shop.aWelcomeMessageStart')}" value="${data.data.request.udvozlo_uzenet == null ? '' : data.data.request.udvozlo_uzenet.substring(0, data.data.request.udvozlo_uzenet.indexOf('<nevem>')) == null ? '' : data.data.request.udvozlo_uzenet.substring(0, data.data.request.udvozlo_uzenet.indexOf('<nevem>'))}">
                            <span class="shopInput center" style="padding: 8px">${data.data.request.name}</span>
                            <input class="shopInput" type="text" id="kinezetUdvozloUzenetVegeText" placeholder="${Lang.queryJS('shop.aWelcomeMessageEnd')}" value="${data.data.request.udvozlo_uzenet == null ? '' : data.data.request.udvozlo_uzenet.substring(data.data.request.udvozlo_uzenet.indexOf('<nevem>') + '<nevem>'.length) == null ? '' : data.data.request.udvozlo_uzenet.substring(data.data.request.udvozlo_uzenet.indexOf('<nevem>') + '<nevem>'.length)}">
                        </div>
                        <div class="row">
                            <button class="shopButton" id="kinezetUdvozloUzenetSubmit">${Lang.queryJS('shop.aWelcomeMessageHeader')} ${Lang.queryJS('shop.aUpdate')}</button>
                            <button class="shopButton" id="kinezetUdvozloUzenetReset">${Lang.queryJS('shop.aWelcomeMessageHeader')} ${Lang.queryJS('shop.aRemove')}</button>
                        </div>
                    </div>
                    <div class="column shopDiv flexBasis">
                        <h3>${Lang.queryJS('shop.aLeaveMessageHeader')}</h3>
                        <p>${Lang.queryJS('shop.aLeaveMessageDesc')}</p>
                        <div id="render" class="ui container">
                            <div id="preview" class="ui">
                                <p id="kinezetKilepoUzenetOutput" class="render text-center" style="font-family: 'Minecraft'; font-weight: normal; font-style: normal; line-height: 1.5;"></p>
                            </div>
                        </div>
                        <div class="row noGap">
                            <input class="shopInput right" type="text" id="kinezetKilepoUzenetElejeText" placeholder="${Lang.queryJS('shop.aLeaveMessageStart')}" value="${data.data.request.kilepo_uzenet == null ? '' : data.data.request.kilepo_uzenet.substring(0, data.data.request.kilepo_uzenet.indexOf('<nevem>')) == null ? '' : data.data.request.kilepo_uzenet.substring(0, data.data.request.kilepo_uzenet.indexOf('<nevem>'))}">
                            <span class="shopInput center" style="padding: 8px">${data.data.request.name}</span>
                            <input class="shopInput" type="text" id="kinezetKilepoUzenetVegeText" placeholder="${Lang.queryJS('shop.aLeaveMessageEnd')}" value="${data.data.request.kilepo_uzenet == null ? '' : data.data.request.kilepo_uzenet.substring(data.data.request.kilepo_uzenet.indexOf('<nevem>') + '<nevem>'.length) == null ? '' : data.data.request.kilepo_uzenet.substring(data.data.request.kilepo_uzenet.indexOf('<nevem>') + '<nevem>'.length)}">
                        </div>
                        <div class="row">
                            <button class="shopButton" id="kinezetKilepoUzenetSubmit">${Lang.queryJS('shop.aLeaveMessageHeader')} ${Lang.queryJS('shop.aUpdate')}</button>
                            <button class="shopButton" id="kinezetKilepoUzenetReset">${Lang.queryJS('shop.aLeaveMessageHeader')} ${Lang.queryJS('shop.aRemove')}</button>
                        </div>
                    </div>
                    <div class="column shopDiv flexBasis">
                        <h3>${Lang.queryJS('shop.aWelcomeSoundHeader')}</h3>
                        <p>${Lang.queryJS('shop.aWelcomeSoundDesc')}</p>
                        <div class="settingsSelectContainer">
                            <div class="settingsSelectSelected" id="shopUdvozloHangSelectSelected">${Lang.queryJS('shop.aWelcomeSoundSelect')}</div>
                            <div class="settingsSelectOptions" id="shopUdvozloHangSelectOptions" style="background-color: rgba(0, 0, 0, 0.61); backdrop-filter: blur(5px);" hidden>
                            </div>
                        </div>
                        <button class="shopButton" id="kinezetUdvozloHangSubmit">${Lang.queryJS('shop.aWelcomeSoundHeader')} ${Lang.queryJS('shop.aUpdate')}</button>
                    </div>
                    <div class="column shopDiv flexBasis">
                        <h3>${Lang.queryJS('shop.aLeaveSoundHeader')}</h3>
                        <p>${Lang.queryJS('shop.aLeaveSoundDesc')}</p>
                        <div class="settingsSelectContainer">
                            <div class="settingsSelectSelected" id="shopKilepoHangSelectSelected">${Lang.queryJS('shop.aLeaveSoundSelect')}</div>
                            <div class="settingsSelectOptions" id="shopKilepoHangSelectOptions" style="background-color: rgba(0, 0, 0, 0.61); backdrop-filter: blur(5px);" hidden>
                            </div>
                        </div>
                        <button class="shopButton" id="kinezetKilepoHangSubmit">${Lang.queryJS('shop.aLeaveSoundHeader')} ${Lang.queryJS('shop.aUpdate')}</button>
                    </div>
                    <div class="column shopDiv flexBasis">
                        <h3>${Lang.queryJS('shop.aChatHeader')}</h3>
                        <p>${Lang.queryJS('shop.aChatDesc')}</p>
                        <div id="render" class="ui container">
                            <div id="preview" class="ui">
                                <p id="kinezetChatSzinOutput" class="render text-center" style="font-family: 'Minecraft'; font-weight: normal; font-style: normal; line-height: 1.5;"></p>
                            </div>
                        </div>
                        <div class="settingsSelectContainer">
                            <div class="settingsSelectSelected" id="shopChatSzinSelectSelected">${Lang.queryJS('shop.aChatSelect')}</div>
                            <div class="settingsSelectOptions" id="shopChatSzinSelectOptions" style="background-color: rgba(0, 0, 0, 0.61); backdrop-filter: blur(5px);" hidden>
                            </div>
                        </div>
                        <button class="shopButton" id="kinezetChatSzinSubmit">${Lang.queryJS('shop.aChatHeader')} ${Lang.queryJS('shop.aUpdate')}</button>
                    </div>
                </div>`
                } else {
                    shopHTML += `<h3>${Lang.queryJS('shop.noPermission')}</h3>`
                }
                
            shopHTML += `</div>
            <div class="shopDiv" id="shop_playcoin" ${page == 'playcoin' ? '' : 'style="display: none"'}>
                <h2>${Lang.queryJS('shop.send')}</h2>
                <hr>
                <p>${Lang.queryJS('shop.sendDesc')}</p>
                <div class="row">
                    <input type="text" class="shopInput" id="playcoinPlayer" placeholder="${Lang.queryJS('shop.playername')}" maxlength="16" minlength="3">
                    <button class="shopButton" id="playcoinPlayerCheck">${Lang.queryJS('shop.sendCheck')}</button>
                </div>
                <div class="row">
                    <input type="number" class="shopInput" id="playcoinValue" placeholder="${Lang.queryJS('shop.playcoin')}" value="200" min="200" max="${data.data.request.playcoin}">
                    <button class="shopButton" id="playcoinSend" disabled>${Lang.queryJS('shop.sendPC')}</button>
                </div>
            </div>
        </div>
        <h2 class="shopFooter" id="shopFooter">${Lang.queryJS('shop.footer')}</h2>
    </div>`

    document.getElementById("shopContainer").innerHTML = shopHTML;

    document.querySelectorAll(".shopMenu").forEach(element => {
        element.onclick = () => {
            document.querySelectorAll(".shopMenu").forEach(element => {
                element.classList.remove("active")
            })
            element.classList.add("active")
            if (element.innerHTML == Lang.queryJS('shop.profile')) {
                shopPage = "profil"
                $("#shop_beallitasok").slideUp("slow")
                $("#shop_kinezet").slideUp("slow")
                $("#shop_playcoin").slideUp("slow")
                $("#shop_profil").slideDown("slow")
            } else if (element.innerHTML == Lang.queryJS('shop.settings')) {
                shopPage = "beallitasok"
                $("#shop_profil").slideUp("slow")
                $("#shop_kinezet").slideUp("slow")
                $("#shop_playcoin").slideUp("slow")
                $("#shop_beallitasok").slideDown("slow")
            } else if (element.innerHTML == Lang.queryJS('shop.appearance')) {
                shopPage = "kinezet"
                $("#shop_profil").slideUp("slow")
                $("#shop_beallitasok").slideUp("slow")
                $("#shop_playcoin").slideUp("slow")
                $("#shop_kinezet").slideDown("slow")
            } else if (element.innerHTML == Lang.queryJS('shop.send')) {
                shopPage = "playcoin"
                $("#shop_profil").slideUp("slow")
                $("#shop_beallitasok").slideUp("slow")
                $("#shop_kinezet").slideUp("slow")
                $("#shop_playcoin").slideDown("slow")
            }
        }
    })

    selectedSkinFile = null

    document.getElementById('shopFooter').onclick = () => {
        shell.openExternal("https://playclan.net/shop/")
    }

    document.getElementById('skinSelector').onclick = () => {
        let options = {
            title: Lang.queryJS('shop.skinSelect'),
            properties: ['openFile'],
            defaultPath: remote.app.getPath('documents'),
        }
    
        // Show the open (folder) dialog.
        remote.dialog.showOpenDialog(remote.getCurrentWindow(), options)
            .then((result) => {
                // Bail early if user cancelled dialog.
                if (result.canceled) { return }

                selectedSkinFile = result.filePaths[0]
    
                // Get the selected path.
                let path = require('path').basename(selectedSkinFile);
    
                // More processing...
                document.getElementById("skinSelector").innerText = Lang.queryJS('shop.skinSelect') + " (" + path + ")"
            })
    }

    document.getElementById("skinUpload").onclick = () => {
        if (selectedSkinFile != null) {
            filePathToBlob(selectedSkinFile).then(blob => {
                let formData = new FormData();
                formData.append('image', blob, require('path').basename(selectedSkinFile));
                fetch('https://playclan.net/shop/skin_upload_api', {
                    method: 'POST',
                    body: formData,
                    headers: {
                        'Authorization': `Bearer ${ConfigManager.getSelectedAccount().accessToken}`
                    }
                }).then(res =>  { 
                    return res.text()
                }).then(res => {
                    if (res == "Success") {
                        showLaunchFailure(Lang.queryJS('shop.uploadSkinHeader'), Lang.queryJS('shop.uploadSkinDesc'))
                        loadShop(shopPage)
                    } else {
                        console.log(res)
                        showLaunchFailure(Lang.queryJS('shop.uploadSkinErrorHeader'), Lang.queryJS('shop.uploadSkinErrorDesc'))
                    }
                })
            })
        } else {
            showLaunchFailure(Lang.queryJS('shop.uploadSkinErrorHeader'), Lang.queryJS('shop.uploadSkinErrorDesc'))
        }
    }

    document.getElementById("ipProtectionCurrent").onclick = async () => {
        const ipResponse = await shopRequest({ type: 'request', data: 'ip' })
        await updateProtectedIp(ipResponse.response["token-ip"], 'shop.ipProtSuccessHeader', 'shop.ipProtErrorHeader')
    }

    document.getElementById("ipProtectionOther").onclick = async () => {
        $("#ipProtectionOtherRow").slideToggle("slow")
    }

    document.getElementById("ipProtectionOtherSubmit").onclick = () =>
        updateProtectedIp(document.getElementById("ipProtectionInput").value, 'shop.ipProtSuccessHeader', 'shop.ipProtErrorHeader')

    document.getElementById("ipProtectionDelete").onclick = () =>
        updateProtectedIp('', 'shop.ipProtSuccessDeleteHeader', 'shop.ipProtErrorDeleteHeader')

    bindSettingsSelect()

    document.addEventListener('click', closeSettingsSelect)

    if (kinezetPermission.data.request) {
        const color = {
            '1': 'blue',
            '2': 'green',
            '3': 'darkaqua',
            '4': 'red',
            '5': 'purple',
            '6': 'orange',
            '7': 'gray',
            '8': 'darkgray',
            '9': 'lightblue',
            '0': 'black',
            'a': 'lime',
            'b': 'aqua',
            'c': 'lightred',
            'd': 'pink',
            'e': 'yellow',
            'f': 'white'
        }

        const kinezetPrefixText = $('#kinezetPrefixText')
        const kinezetSuffixText = $('#kinezetSuffixText')
        const kinezetUdvozloUzenetElejeText = $('#kinezetUdvozloUzenetElejeText')
        const kinezetUdvozloUzenetVegeText = $('#kinezetUdvozloUzenetVegeText')
        const kinezetKilepoUzenetElejeText = $('#kinezetKilepoUzenetElejeText')
        const kinezetKilepoUzenetVegeText = $('#kinezetKilepoUzenetVegeText')
        const shopChatSzinSelectSelected = $('#shopChatSzinSelectSelected')

        const kinezetPrefixSuffixOutput = $('#kinezetPrefixSuffixOutput')
        const kinezetUdvozloUzenetOutput = $('#kinezetUdvozloUzenetOutput')
        const kinezetKilepoUzenetOutput = $('#kinezetKilepoUzenetOutput')
        const kinezetChatSzinOutput = $('#kinezetChatSzinOutput')
        let append

        kinezetPrefixText.keyup(function() {
            renderKinezetPrefixSuffixText()
        });

        kinezetSuffixText.keyup(function() {
            renderKinezetPrefixSuffixText()
        });

        function renderKinezetPrefixSuffixText() {
            append = ''
            kinezetPrefixSuffixOutput.html(replacers($(kinezetPrefixText).val().trim()) + data.data.request.name + replacers($(kinezetSuffixText).val().trim()))
        }

        kinezetUdvozloUzenetElejeText.keyup(function() {
            renderKinezetUdvozloUzenetText()
        });

        kinezetUdvozloUzenetVegeText.keyup(function() {
            renderKinezetUdvozloUzenetText()
        });

        function renderKinezetUdvozloUzenetText() {
            append = ''
            kinezetUdvozloUzenetOutput.html(replacers($(kinezetUdvozloUzenetElejeText).val() + data.data.request.name + $(kinezetUdvozloUzenetVegeText).val()))
        }

        kinezetKilepoUzenetElejeText.keyup(function() {
            renderKinezetKilepoUzenetText()
        });

        kinezetKilepoUzenetVegeText.keyup(function() {
            renderKinezetKilepoUzenetText()
        });

        function renderKinezetKilepoUzenetText() {
            append = ''
            kinezetKilepoUzenetOutput.html(replacers($(kinezetKilepoUzenetElejeText).val() + data.data.request.name +$(kinezetKilepoUzenetVegeText).val()))
        }

        shopChatSzinSelectSelected.change(function() {
            renderShopChatSzinSelectSelected()
        });

        function renderShopChatSzinSelectSelected() {
            append = ''
            if (getSelectedDropdown("shopChatSzinSelectOptions") == "off" || getSelectedDropdown("shopChatSzinSelectOptions") == undefined) {
                kinezetChatSzinOutput.html(replacers(`§f${data.data.request.name}§7: ` + "§b" + Lang.queryJS('shop.aChatTest')))
            } else {
                kinezetChatSzinOutput.html(replacers(`§f${data.data.request.name}§7: ` + "§" + getSelectedDropdown("shopChatSzinSelectOptions") + Lang.queryJS('shop.aChatTest')))
            }
        }

        function replacers(string) {
            replaced = string
                .replace(/&([a-f0-9])/gi, setColor)
                .replace(/§([a-f0-9])/gi, setColor)
                .replace(/&k/gi, setMagic)
                .replace(/§k/gi, setMagic)
                .replace(/&l/gi, '<strong>')
                .replace(/§l/gi, '<strong>')
                .replace(/&m/gi, '<s>')
                .replace(/§m/gi, '<s>')
                .replace(/&n/gi, '<u>')
                .replace(/§n/gi, '<u>')
                .replace(/&o/gi, '<em>')
                .replace(/§o/gi, '<em>')
                .replace(/§r/gi, resetFormat)
                .replace(/&r/gi, resetFormat)
                .replace(/<nevem>/gi, data.data.request.name)
            return replaced
        }

        function setColor(match) {
            const value = color[match.substr(1, match.length)]
            addClose;
            return '<span class="' + value + '">'
        }

        function setMagic(match) {
            return '<span class="magic"></span>'
        }

        function getMagic() {
            return Math.random().toString(16).substr(1,2).split('.').join("")
        }

        function runMagic() {
            $('.magic').text(getMagic)
            magicTimer = window.setTimeout(runMagic, 60)
        }
        window.clearTimeout(magicTimer)
        runMagic()

        function resetFormat(match) {
            addClose
            return '</strong></s></u></em><span class="white">'
        }

        function addClose() {
            append = '</span>' + append
        }

        function setShopSelectOptions(name, arr, selected, onSelect){
            const cont = document.getElementById(`shop${name}SelectOptions`)
            cont.innerHTML = ''
            for(let opt of arr) {
                const d = document.createElement('DIV')
                d.innerHTML = opt.name
                d.setAttribute('value', opt.fullName)
                if(opt.fullName === selected) {
                    d.setAttribute('selected', '')
                    document.getElementById(`shop${name}SelectSelected`).innerHTML = opt.name
                }
                d.addEventListener('click', function(e) {
                    this.parentNode.previousElementSibling.innerHTML = this.innerHTML
                    for(let sib of this.parentNode.children){
                        sib.removeAttribute('selected')
                    }
                    this.setAttribute('selected', '')
                    closeSettingsSelect()
                    onSelect?.()
                })
                cont.appendChild(d)
            }
        }

        const soundOptions = [
            {fullName: 'off', name: Lang.queryJS('shop.aSoundOff')},
            {fullName: 'block.wooden_door.open', name: Lang.queryJS('shop.aSoundDoor')},
            {fullName: 'block.wooden_trapdoor.open', name: Lang.queryJS('shop.aSoundTrapdoor')},
            {fullName: 'entity.experience_orb.pickup', name: Lang.queryJS('shop.aSoundXp')},
            {fullName: 'entity.player.levelup', name: Lang.queryJS('shop.aSoundLevelup')},
            {fullName: 'entity.item.pickup', name: Lang.queryJS('shop.aSoundItem')},
        ]

        setShopSelectOptions('UdvozloHang', soundOptions, data.data.request.udvozlo_hang)
        setShopSelectOptions('KilepoHang', soundOptions, data.data.request.kilepo_hang)

        setShopSelectOptions(
            'ChatSzin',
            [
                {fullName: '0', name: Lang.queryJS('shop.aBlack')},
                {fullName: '1', name: Lang.queryJS('shop.aDarkBlue')},
                {fullName: '2', name: Lang.queryJS('shop.aDarkGreen')},
                {fullName: '3', name: Lang.queryJS('shop.aDarkAqua')},
                {fullName: '4', name: Lang.queryJS('shop.aDarkRed')},
                {fullName: '5', name: Lang.queryJS('shop.aDarkPurple')},
                {fullName: '6', name: Lang.queryJS('shop.aGold')},
                {fullName: '7', name: Lang.queryJS('shop.aGray')},
                {fullName: '8', name: Lang.queryJS('shop.aDarkGray')},
                {fullName: '9', name: Lang.queryJS('shop.aBlue')},
                {fullName: 'a', name: Lang.queryJS('shop.aGreen')},
                {fullName: 'b', name: Lang.queryJS('shop.aAqua')},
                {fullName: 'c', name: Lang.queryJS('shop.aRed')},
                {fullName: 'd', name: Lang.queryJS('shop.aLightPurple')},
                {fullName: 'e', name: Lang.queryJS('shop.aYellow')},
                {fullName: 'f', name: Lang.queryJS('shop.aWhite')},
            ],
            data.data.request.chat_szin,
            renderShopChatSzinSelectSelected
        )

        renderKinezetPrefixSuffixText()
        renderKinezetUdvozloUzenetText()
        renderKinezetKilepoUzenetText()
        renderShopChatSzinSelectSelected()

        document.getElementById("kinezetRangSubmit").onclick = () =>
            saveAppearance('rang', { rang: document.getElementById("kinezetRangText").value.trim() })

        document.getElementById("kinezetPrefixSubmit").onclick = () => saveAppearance('prefixsuffix', {
            prefix: document.getElementById("kinezetPrefixText").value.trim(),
            suffix: document.getElementById("kinezetSuffixText").value.trim()
        })

        document.getElementById("kinezetUdvozloUzenetSubmit").onclick = () => saveAppearance('udvozlouzenet', {
            udvozlouzenet: document.getElementById("kinezetUdvozloUzenetElejeText").value.trim() + "<nevem>" + document.getElementById("kinezetUdvozloUzenetVegeText").value.trim()
        })

        document.getElementById("kinezetKilepoUzenetSubmit").onclick = () => saveAppearance('kilepouzenet', {
            kilepouzenet: document.getElementById("kinezetKilepoUzenetElejeText").value.trim() + "<nevem>" + document.getElementById("kinezetKilepoUzenetVegeText").value.trim()
        })

        document.getElementById("kinezetUdvozloHangSubmit").onclick = () =>
            saveAppearance('udvozlohang', { udvozlohang: getSelectedDropdown("shopUdvozloHangSelectOptions") })

        document.getElementById("kinezetKilepoHangSubmit").onclick = () =>
            saveAppearance('kilepohang', { kilepohang: getSelectedDropdown("shopKilepoHangSelectOptions") })

        document.getElementById("kinezetChatSzinSubmit").onclick = () =>
            saveAppearance('chatszin', { chatszin: getSelectedDropdown("shopChatSzinSelectOptions") })

        document.getElementById("kinezetRangReset").onclick = () => saveAppearance('rang', { rang: '' })
        document.getElementById("kinezetPrefixReset").onclick = () => saveAppearance('prefixsuffix', { prefix: '', suffix: '' })
        document.getElementById("kinezetUdvozloUzenetReset").onclick = () => saveAppearance('udvozlouzenet', { udvozlouzenet: '' })
        document.getElementById("kinezetKilepoUzenetReset").onclick = () => saveAppearance('kilepouzenet', { kilepouzenet: '' })
    }

    document.getElementById("playcoinPlayer").onkeyup = (e) => {
        const check = document.getElementById("playcoinPlayer")
        check.classList.remove('error')
        check.classList.remove('success')
        document.getElementById("playcoinSend").disabled = true
    }

    document.getElementById("playcoinPlayerCheck").onclick = async () => {
        const check = document.getElementById("playcoinPlayer")
        if (check.value.length >= 3 && check.value.length <= 16) {
            const callback = await shopRequestOrAlert({ type: 'request', data: 'exists', player: check.value })
            if (callback.data.request == 1) {
                check.classList.remove('error')
                check.classList.add('success')
                document.getElementById("playcoinSend").disabled = false
            } else {
                check.classList.add('error')
                check.classList.remove('success')
                document.getElementById("playcoinSend").disabled = true
            }
        }
    }

    document.getElementById("playcoinSend").onclick = async () => {
        const check = document.getElementById("playcoinPlayer")
        const player = document.getElementById("playcoinPlayer").value
        const playcoin = document.getElementById("playcoinValue").value
        const callback = await shopRequestOrAlert({ type: 'update', data: 'sendpc', player, playcoin })
        check.classList.remove('error')
        check.classList.remove('success')
        document.getElementById("playcoinSend").disabled = true
        if (callback.data.update == true) {
            showLaunchFailure(Lang.queryJS('shop.sendPCSuccess'), Lang.queryJS('shop.sendPCSuccessDesc'))
            loadShop(shopPage)
        } else if (callback.data.update == "ratelimit") {
            showLaunchFailure(Lang.queryJS('shop.sendPCError'), Lang.queryJS('shop.sendPCErrorRateLimit'))
        } else {
            showLaunchFailure(Lang.queryJS('shop.sendPCError'), Lang.queryJS('shop.sendPCErrorDesc'))
        }
    }

    document.getElementById('shopRefresh').onclick = async () => loadShop(shopPage)
}

function getSelectedDropdown(id) {
    const dropdown = document.getElementById(id)
    for (let opt of dropdown.children) {
        if (opt.hasAttribute('selected')) {
            return opt.getAttribute('value')
        }
    }
}

function filePathToBlob(filePath) {
    return new Promise((resolve, reject) => {
      require('fs').readFile(filePath, (err, data) => {
        if (err) {
          reject(err);
          return;
        }
  
        const blob = new Blob([data], { type: 'application/octet-stream' });
        resolve(blob);
      });
    });
  }

//Shop button
document.getElementById('shopButton').onclick = async () => {
    if (!isAnimating) {
        if (ConfigManager.getSelectedAccount().type == 'playclan') {
            $('#landingContainer *').removeAttr('tabindex')
            if (shopActive) {
                updateSelectedAccount(ConfigManager.getSelectedAccount())
                $('#landingContainer *').removeAttr('tabindex')
                $('#shopContainer *').attr('tabindex', '-1')
            } else {

                shopPage = "profil"
                loadShop(shopPage)

                $('#landingContainer *').attr('tabindex', '-1')
                $('#shopContainer, #shopContainer *').removeAttr('tabindex')
            }

            slideShop(!shopActive)
            shopActive = !shopActive
        } else {
            showLaunchFailure(Lang.queryJS('shop.loginError'), Lang.queryJS('shop.loginErrorDesc'))
        }
    }
}


document.getElementById('image_seal').onclick = async () => {
    if (!document.getElementById('image_seal').disabled) {
        if (!document.getElementById('update_container').getAttribute('update')) {
            await prepareSettings()
            switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
                settingsNavItemListener(document.getElementById('settingsNavAbount'), false)
            })
        }
    }
}

// Bind news button.
document.getElementById('newsButton').onclick = () => {
    if (!isAnimating) {
        // Toggle tabbing.
        if(newsActive){
            $('#landingContainer *').removeAttr('tabindex')
            $('#newsContainer *').attr('tabindex', '-1')
        } else {
            $('#landingContainer *').attr('tabindex', '-1')
            $('#newsContainer, #newsContainer *, #lower, #lower #center *').removeAttr('tabindex')
            if(newsAlertShown){
                $('#newsButtonAlert').fadeOut(SLIDE_MS)
                newsAlertShown = false
                ConfigManager.setNewsCacheDismissed(true)
                ConfigManager.save()
            }
        }
        slide_(!newsActive)
        newsActive = !newsActive
    }
}

// Array to store article meta.
let newsArr = null

// Bind retry button.
newsErrorRetry.onclick = () => {
    $('#newsErrorFailed').fadeOut(250, () => {
        initNews()
        $('#newsErrorLoading').fadeIn(250)
    })
}

newsArticleContentScrollable.onscroll = (e) => {
    if(e.target.scrollTop > Number.parseFloat($('.newsArticleSpacerTop').css('height'))){
        newsContent.setAttribute('scrolled', '')
    } else {
        newsContent.removeAttribute('scrolled')
    }
}

/**
 * Reload the news without restarting.
 * 
 * @returns {Promise.<void>} A promise which resolves when the news
 * content has finished loading and transitioning.
 */
function reloadNews(){
    return new Promise((resolve, reject) => {
        $('#newsContent').fadeOut(250, () => {
            $('#newsErrorLoading').fadeIn(250)
            initNews().then(() => {
                resolve()
            })
        })
    })
}

let newsAlertShown = false

/**
 * Show the news alert indicating there is new news.
 */
function showNewsAlert(){
    newsAlertShown = true
    $(newsButtonAlert).fadeIn(250)
}

/**
 * Initialize News UI. This will load the news and prepare
 * the UI accordingly.
 * 
 * @returns {Promise.<void>} A promise which resolves when the news
 * content has finished loading and transitioning.
 */
async function initNews(){

    const news = await loadNews()

    newsArr = news?.articles || null

    if(newsArr == null){
        // News Loading Failed
        await $('#newsErrorLoading').fadeOut(250).promise()
        await $('#newsErrorFailed').fadeIn(250).promise()

    } else if(newsArr.length === 0) {
        // No News Articles
        ConfigManager.setNewsCache({
            date: null,
            content: null,
            dismissed: false
        })
        ConfigManager.save()

        await $('#newsErrorLoading').fadeOut(250).promise()
        await $('#newsErrorNone').fadeIn(250).promise()
    } else {
        // Success
        const lN = newsArr[0]
        const cached = ConfigManager.getNewsCache()
        let newHash = await digestMessage(lN.content)
        let newDate = new Date(lN.date)
        let isNew = false

        if(cached.date != null && cached.content != null){

            if(new Date(cached.date) >= newDate){

                // Compare Content
                if(cached.content !== newHash){
                    isNew = true
                    showNewsAlert()
                } else {
                    if(!cached.dismissed){
                        isNew = true
                        showNewsAlert()
                    }
                }

            } else {
                isNew = true
                showNewsAlert()
            }

        } else {
            isNew = true
            showNewsAlert()
        }

        if(isNew){
            ConfigManager.setNewsCache({
                date: newDate.getTime(),
                content: newHash,
                dismissed: false
            })
            ConfigManager.save()
        }

        const switchHandler = (forward) => {
            let cArt = parseInt(newsContent.getAttribute('article'))
            let nxtArt = forward ? (cArt >= newsArr.length-1 ? 0 : cArt + 1) : (cArt <= 0 ? newsArr.length-1 : cArt - 1)
    
            displayArticle(newsArr[nxtArt], nxtArt+1)
        }

        document.getElementById('newsNavigateRight').onclick = () => { switchHandler(true) }
        document.getElementById('newsNavigateLeft').onclick = () => { switchHandler(false) }
        await $('#newsErrorContainer').fadeOut(250).promise()
        displayArticle(newsArr[0], 1)
        await $('#newsContent').fadeIn(250).promise()
    }


}

/**
 * Add keyboard controls to the news UI. Left and right arrows toggle
 * between articles. If you are on the landing page, the up arrow will
 * open the news UI.
 */
document.addEventListener('keydown', (e) => {
    if(e.key === 'Escape' && !isAnimating && !isOverlayVisible() && getCurrentView() === VIEWS.landing){
        const open = shopActive ? 'shopButton' : newsActive ? 'newsButton' : eventsActive ? 'eventsButton' : null
        if(open) document.getElementById(open).click()
        return
    }
    if(newsActive){
        if(e.key === 'ArrowRight' || e.key === 'ArrowLeft'){
            document.getElementById(e.key === 'ArrowRight' ? 'newsNavigateRight' : 'newsNavigateLeft').click()
        }
        // Interferes with scrolling an article using the down arrow.
        // Not sure of a straight forward solution at this point.
        // if(e.key === 'ArrowDown'){
        //     document.getElementById('newsButton').click()
        // }
    } else {
        if(getCurrentView() === VIEWS.landing){
            if(e.key === 'ArrowUp' && !eventsActive && !shopActive && !isOverlayVisible()){
                document.getElementById('newsButton').click()
            }
        }
    }
})

/**
 * Display a news article on the UI.
 * 
 * @param {Object} articleObject The article meta object.
 * @param {number} index The article index.
 */
function displayArticle(articleObject, index){
    newsArticleTitle.replaceChildren(...outsideHTML(articleObject.title))
    newsArticleTitle.href = articleObject.link
    newsArticleAuthor.replaceChildren(...outsideHTML(Lang.queryJS('news.writtenby') + articleObject.author))
    newsArticleDate.innerHTML = articleObject.displayDate
    newsArticleComments.textContent = articleObject.comments
    newsArticleComments.href = articleObject.commentsLink
    newsArticleContentScrollable.innerHTML = '<div id="newsArticleContentWrapper"><div class="newsArticleSpacerTop"></div><div class="newsArticleSpacerBot"></div></div>'
    newsArticleContentScrollable.querySelector('.newsArticleSpacerTop').after(...outsideHTML(articleObject.content))
    Array.from(newsArticleContentScrollable.getElementsByClassName('bbCodeSpoilerButton')).forEach(v => {
        v.onclick = () => {
            const text = v.parentElement.getElementsByClassName('bbCodeSpoilerText')[0]
            text.style.display = text.style.display === 'block' ? 'none' : 'block'
        }
    })
    newsNavigationStatus.innerHTML = index + ' / ' + newsArr.length
    newsContent.setAttribute('article', index-1)
}

/**
 * Load news information from the RSS feed specified in the
 * distribution index.
 */
async function loadNews(){

    const distroData = await DistroAPI.getDistribution()
    if(!distroData.rawDistribution.rss) {
        loggerLanding.debug('No RSS feed provided.')
        return null
    }

    const promise = new Promise((resolve, reject) => {
        
        const newsFeed = distroData.rawDistribution.rss
        const newsHost = new URL(newsFeed).origin + '/'
        $.ajax({
            url: newsFeed + '?time=' + Date.now(),
            success: (data) => {
                const items = $(data).find('item')
                const articles = []

                for(let i=0; i<items.length; i++){
                // JQuery Element
                    const el = $(items[i])

                    // Resolve date.
                    const date = new Date(el.find('pubDate').text()).toLocaleDateString('en-US', {month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: 'numeric'})

                    const displayDate = new Date(el.find('pubDate').text()).toLocaleDateString('hu-HU', {month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: 'numeric'})

                    // Selectors do not match prefixed XML tags, so those are read by tag name.
                    const prefixed = (name) => items[i].getElementsByTagName(name)[0]?.textContent ?? ''

                    // Resolve comments.
                    let comments = prefixed('slash:comments') || '0'
                    comments = comments + ' ' + Lang.queryJS('news.comments')

                    // Fix relative links in content.
                    let content = prefixed('content:encoded')
                    let regex = /src="(?!http:\/\/|https:\/\/)(.+?)"/g
                    let matches
                    while((matches = regex.exec(content))){
                        content = content.replace(`"${matches[1]}"`, `"${newsHost + matches[1]}"`)
                    }

                    // Remove height and width attributes from img tags.
                    content = content.replace(/<img[^>]*>/g, (match) => {
                        return match.replace(/(height|width)\s*=\s*"\d+"/gi, '')
                    })

                    let link   = el.find('link').text()
                    let title  = el.find('title').text()
                    let author = prefixed('dc:creator')

                    // Generate article.
                    articles.push(
                        {
                            link,
                            title,
                            date,
                            displayDate,
                            author,
                            content,
                            comments,
                            commentsLink: link + '#comments'
                        }
                    )
                }
                resolve({
                    articles
                })
            },
            timeout: 2500
        }).catch(err => {
            resolve({
                articles: null
            })
        })
    })

    return await promise
}

ipcRenderer.on('game-state', (event, arg) => {
    isGameRunning = arg
    if(isGameRunning){
        document.getElementById('launch_button').classList.add('running')
    } else {
        document.getElementById('launch_button').classList.remove('running')
    }
    drawContinue()
    preparePlayTime()
})

ipcRenderer.on('join-server', (event, server) => {
    joinServer(server)
})

function joinServer(server) {
    if(!FEATURES.serverConnect) return
    const accLen = Object.keys(ConfigManager.getAuthAccounts()).length
    if (accLen >= 1) {
        if (isGameRunning) {
            setOverlayContent(
                "game is running",
                server,
                "Ok"
            )
            setOverlayHandler(async () => {
                if (webPort != null) {
                    const myHeaders = new Headers();
                    myHeaders.append("Content-Type", "application/x-www-form-urlencoded");

                    const urlencoded = new URLSearchParams();
                    urlencoded.append("connect", "SkyBlock");
                    urlencoded.append("token", "ok");

                    const requestOptions = {
                        method: "POST",
                        headers: myHeaders,
                        body: urlencoded,
                        redirect: "follow"
                    };

                    fetch("http://127.0.0.1:" + webPort + "/connect", requestOptions)
                    .then((response) => response.text())
                    .then((result) => console.log(result))
                    .catch((error) => console.error(error));
                }
                proc
                toggleOverlay(false, false)
            })
            setDismissHandler(() => {
                toggleOverlay(false, false)
            })
            toggleOverlay(true, true)
            toggleLaunchArea(false)
        } else {
            setOverlayContent(
                "game is not running",
                server,
                "Ok"
            )
            setOverlayHandler(() => {
                document.getElementById('launch_button').click()
                toggleOverlay(false, false)
            })
            setDismissHandler(() => {
                toggleOverlay(false, false)
            })
            toggleOverlay(true, true)
            toggleLaunchArea(false)
        }
    }
}

//Events button
document.getElementById('eventsButton').onclick = async () => {
    isAnimating = true
    $('#landingContainer *').removeAttr('tabindex')
    if (!eventsActive) {

        if(FEATURES.events) fetchEvents(true)
        else showServers()

        $('#landingContainer *').attr('tabindex', '-1')
        $('#eventsContainer, #eventsContainer *').removeAttr('tabindex')
    }

    slideEvents(!eventsActive)
    eventsActive = !eventsActive
    setTimeout(() => {
        isAnimating = false
    }, SLIDE_MS)
}

function slideEvents(right){
    document.getElementById('eventsButtonAlert').style.display = 'none'
    const lCUpper = document.querySelector('#landingContainer > #upper')
    const lCLLeft = document.querySelector('#landingContainer > #lower > #left')
    const lCLCenter = document.querySelector('#landingContainer > #lower > #center')
    const lCLRight = document.querySelector('#landingContainer > #lower > #right')
    const eventsBtn = document.querySelector('#landingContainer > #upper > #left > #image_seal_container > #eventsButtonContainer')
    const landingContainer = document.getElementById('landingContainer')
    const eventsContainer = document.querySelector('#landingContainer > #eventsContainer')

    eventsContainer.style.transition = 'right var(--slide) ease'
    eventsContainer.style.overflowY = 'hidden'

    // Nothing on the panel takes focus while it is off the screen.
    eventsContainer.inert = !right

    if(right){
        lCUpper.style.transition = 'left var(--slide) ease'
        lCLLeft.style.transition = 'left var(--slide) ease'
        lCLCenter.style.transition = 'left var(--slide) ease'
        lCLRight.style.transition = 'left var(--slide) ease'
        eventsBtn.style.transition = 'left var(--slide) ease'

        landingContainer.style.background = 'rgba(0, 0, 0, 0.50)'
        eventsContainer.style.right = '0'
        lCUpper.style.left = '+100%'
        lCLLeft.style.left = '+100%'
        lCLCenter.style.left = '+100%'
        lCLRight.style.left = '+100%'
        eventsBtn.style.left = '-35vh'
        setTimeout(() => {
            if (eventsActive) {
                eventsContainer.style.overflowY = 'scroll'
            }
        }, SLIDE_MS)
    } else {
        eventsContainer.style.overflowY = 'hidden'
        lCUpper.style.transition = 'left var(--slide) ease'
        lCLLeft.style.transition = 'left var(--slide) ease'
        lCLCenter.style.transition = 'left var(--slide) ease'
        lCLRight.style.transition = 'left var(--slide) ease'
        eventsBtn.style.transition = 'left var(--slide) ease'

        landingContainer.style.background = null
        lCUpper.style.left = '0'
        lCLLeft.style.left = '0'
        lCLCenter.style.left = '0'
        lCLRight.style.left = '0'
        eventsBtn.style.left = '0'
        eventsContainer.style.right = '100%'

        setTimeout(() => {
            if (!eventsActive) {
                lCUpper.style.transition = 'top var(--slide) ease'
                lCLLeft.style.transition = 'top var(--slide) ease'
                lCLCenter.style.transition = 'top var(--slide) ease'
                lCLRight.style.transition = 'top var(--slide) ease'
                eventsBtn.style.transition = 'top var(--slide) ease'
            }
        }, SLIDE_MS)
    }
}

// Fetch events from API
async function fetchEvents(isManual = false) {
    try {
        const response = await fetch('https://playclan.net/shop/events')
        const events = await response.json()
        displayEvents(events)
        if (events.length === 0) {
            const eventsContent = document.getElementById('eventsContent')
            eventsContent.style.position = 'absolute'
            eventsContent.style.left = '50%'
            eventsContent.style.top = '50%'
            eventsContent.style.transform = 'translate(-50%, -50%)'
            eventsContent.innerHTML = `<div class="event center"><h3>${Lang.queryJS('events.noEvents')}</h3><p>${Lang.queryJS('events.noEventsDesc')}</p> <button class="eventButton" id="eventRetry">${Lang.queryJS('events.retry')}</button></div>`
            document.getElementById('eventRetry').onclick = () => fetchEvents(true)
        } else {
            // remove position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
            const eventsContent = document.getElementById('eventsContent')
            eventsContent.style.position = 'relative'
            eventsContent.style.left = '0'
            eventsContent.style.top = '0'
            eventsContent.style.transform = 'none'
        }
        if (!isManual && events.length > 0) {
            document.getElementById('eventsButtonAlert').style.display = 'block'
        }
    } catch (error) {
        console.error('Failed to fetch events:', error)
        const eventsContent = document.getElementById('eventsContent')
        eventsContent.style.position = 'absolute'
        eventsContent.style.left = '50%'
        eventsContent.style.top = '50%'
        eventsContent.style.transform = 'translate(-50%, -50%)'
        eventsContent.innerHTML = `<div class="event"><h3>${Lang.queryJS('events.error')}</h3><p>${Lang.queryJS('events.errorDesc')}</p> <button class="eventButton" id="eventRetry">${Lang.queryJS('events.retry')}</button></div>`
        document.getElementById('eventRetry').onclick = () => fetchEvents(true)
    }
}

// Display events in the events container
function displayEvents(events) {
    const eventsContent = document.getElementById('eventsContent')
    eventsContent.innerHTML = events.map(event => `
        <div class="event" style="border-color: ${event.temporary ? 'lightblue' : 'initial'};">
            <div>${event.image ? `<img src="${event.image}" alt="${event.title}" draggable="false">` : ''}
            <h3>${event.title}</h3>
            <p>${event.creator ? `${Lang.queryJS('events.creator')}: ${event.creator}` : ''}</p>
            <hr>
            <p>${Lang.queryJS('events.start')}: ${new Date(event.start_time).toLocaleString()}</p>
            <p>${Lang.queryJS('events.end')}: ${new Date(event.end_time).toLocaleString()}</p></div>
            <hr>
            <p style="user-select: text">${event.text.replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" target="_blank">$1</a>').replace(/(?:\r\n|\r|\n)/g, '<br>')}</p>
        </div>
    `).join('')
}

// Initialize events
if(FEATURES.events) fetchEvents()