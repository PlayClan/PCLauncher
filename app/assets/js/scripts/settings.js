// Requirements
const os     = require('os')
const semver = require('semver')

const DropinModUtil  = require('./assets/js/dropinmodutil')
const { MSFT_OPCODE, MSFT_REPLY_TYPE, MSFT_ERROR, PC_OPCODE, PC_REPLY_TYPE, PC_ERROR } = require('./assets/js/ipcconstants')
const { MicrosoftErrorCode } = require('helios-core/microsoft')

const settingsState = {
    invalid: new Set()
}

function bindSettingsSelect(){
    for(let ele of document.getElementsByClassName('settingsSelectContainer')) {
        const selectedDiv = ele.getElementsByClassName('settingsSelectSelected')[0]

        selectedDiv.onclick = (e) => {
            e.stopPropagation()
            closeSettingsSelect(e.target)
            e.target.nextElementSibling.toggleAttribute('hidden')
            e.target.classList.toggle('select-arrow-active')
        }
    }
}

function closeSettingsSelect(el){
    for(let ele of document.getElementsByClassName('settingsSelectContainer')) {
        const selectedDiv = ele.getElementsByClassName('settingsSelectSelected')[0]
        const optionsDiv = ele.getElementsByClassName('settingsSelectOptions')[0]

        if(!(selectedDiv === el)) {
            selectedDiv.classList.remove('select-arrow-active')
            optionsDiv.setAttribute('hidden', '')
        }
    }
}

/* If the user clicks anywhere outside the select box,
then close all select boxes: */
document.addEventListener('click', closeSettingsSelect)

bindSettingsSelect()


function bindFileSelectors(){
    for(let ele of document.getElementsByClassName('settingsFileSelButton')){
        
        ele.onclick = async e => {
            const isJavaExecSel = ele.id === 'settingsJavaExecSel'
            const directoryDialog = ele.hasAttribute('dialogDirectory') && ele.getAttribute('dialogDirectory') == 'true'
            const properties = directoryDialog ? ['openDirectory', 'createDirectory'] : ['openFile']

            const options = {
                properties,
                // Without it Electron opens the Downloads folder.
                defaultPath: ele.previousElementSibling.value
            }

            if(ele.hasAttribute('dialogTitle')) {
                options.title = ele.getAttribute('dialogTitle')
            }

            if(isJavaExecSel && process.platform === 'win32') {
                options.filters = [
                    { name: 'Executables', extensions: ['exe'] },
                    { name: 'All Files', extensions: ['*'] }
                ]
            }

            const res = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), options)
            if(!res.canceled) {
                ele.previousElementSibling.value = res.filePaths[0]
                if(isJavaExecSel) {
                    await populateJavaExecDetails(ele.previousElementSibling.value)
                }
            }
        }
    }
}

bindFileSelectors()


/**
 * General Settings Functions
 */

/**
  * Bind value validators to the settings UI elements. These will
  * validate against the criteria defined in the ConfigManager (if
  * any). If the value is invalid, the UI will reflect this and saving
  * will be disabled until the value is corrected. This is an automated
  * process. More complex UI may need to be bound separately.
  */
function initSettingsValidators(){
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')
    Array.from(sEls).map((v, index, arr) => {
        const vFn = ConfigManager['validate' + v.getAttribute('cValue')]
        if(typeof vFn === 'function'){
            if(v.tagName === 'INPUT'){
                if(v.type === 'number' || v.type === 'text'){
                    v.addEventListener('keyup', (e) => {
                        const v = e.target
                        if(!vFn(v.value)){
                            settingsState.invalid.add(v.id)
                            v.setAttribute('error', '')
                            settingsSaveDisabled(true)
                        } else {
                            if(v.hasAttribute('error')){
                                v.removeAttribute('error')
                                settingsState.invalid.delete(v.id)
                                if(settingsState.invalid.size === 0){
                                    settingsSaveDisabled(false)
                                }
                            }
                        }
                    })
                }
            }
        }

    })
}

/**
 * Load configuration values onto the UI. This is an automated process.
 */
async function initSettingsValues(){
    setLanguageOptions(Lang.supportedLanguages, ConfigManager.getLanguage())
    const launchOnStartup = ConfigManager.getLaunchOnStartup()
    const startupVersion = ConfigManager.getStartupVersion()
    await setStartupVersionOptions(launchOnStartup ? startupVersion : 'noversion')
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')

    for(const v of sEls) {
        const cVal = v.getAttribute('cValue')
        const serverDependent = v.hasAttribute('serverDependent') // Means the first argument is the server id.
        if(serverDependent && !ConfigManager.getSelectedServer()) continue
        const gFn = ConfigManager['get' + cVal]
        const gFnOpts = []
        if(serverDependent) {
            gFnOpts.push(ConfigManager.getSelectedServer())
        }
        if(typeof gFn === 'function'){
            if(v.tagName === 'INPUT'){
                if(v.type === 'number' || v.type === 'text'){
                    // Special Conditions
                    if(cVal === 'JavaExecutable'){
                        v.value = gFn.apply(null, gFnOpts)
                        await populateJavaExecDetails(v.value)
                    } else if (cVal === 'DataDirectory'){
                        v.value = gFn.apply(null, gFnOpts)
                    } else if(cVal === 'JVMOptions'){
                        v.value = gFn.apply(null, gFnOpts).join(' ')
                    } else {
                        v.value = gFn.apply(null, gFnOpts)
                        // The saved value replaces an invalid one left here.
                        v.removeAttribute('error')
                        settingsState.invalid.delete(v.id)
                        settingsSaveDisabled(settingsState.invalid.size > 0)
                    }
                } else if(v.type === 'checkbox'){
                    v.checked = gFn.apply(null, gFnOpts)
                }
            } else if(v.tagName === 'DIV'){
                if(v.classList.contains('rangeSlider')){
                    // Special Conditions
                    if(cVal === 'MinRAM' || cVal === 'MaxRAM'){
                        let val = gFn.apply(null, gFnOpts)
                        if(val.endsWith('M')){
                            val = Number(val.substring(0, val.length-1))/1024
                        } else {
                            val = Number.parseFloat(val)
                        }

                        v.setAttribute('value', val)
                    } else {
                        v.setAttribute('value', Number.parseFloat(gFn.apply(null, gFnOpts)))
                    }
                }
            }
        }
    }

}

/**
 * Save the settings values.
 */
function saveSettingsValues(){
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')
    Array.from(sEls).map((v, index, arr) => {
        const cVal = v.getAttribute('cValue')
        const serverDependent = v.hasAttribute('serverDependent') // Means the first argument is the server id.
        if(serverDependent && !ConfigManager.getSelectedServer()) return
        const sFn = ConfigManager['set' + cVal]
        const sFnOpts = []
        if(serverDependent) {
            sFnOpts.push(ConfigManager.getSelectedServer())
        }
        if(typeof sFn === 'function'){
            if(v.tagName === 'INPUT'){
                if(v.type === 'number' || v.type === 'text'){
                    // Special Conditions
                    if(cVal === 'JVMOptions'){
                        if(!v.value.trim()) {
                            sFnOpts.push([])
                            sFn.apply(null, sFnOpts)
                        } else {
                            sFnOpts.push(v.value.trim().split(/\s+/))
                            sFn.apply(null, sFnOpts)
                        }
                    } else if(ConfigManager['validate' + cVal]?.(v.value) ?? true){
                        sFnOpts.push(v.value)
                        sFn.apply(null, sFnOpts)
                    }
                } else if(v.type === 'checkbox'){
                    sFnOpts.push(v.checked)
                    sFn.apply(null, sFnOpts)
                    // Special Conditions
                    if(cVal === 'AllowPrerelease'){
                        changeAllowPrerelease(v.checked)
                    } else if(cVal === 'AllowDiscord'){
                        ConfigManager.setAllowDiscord(v.checked)
                    } else if(cVal === 'AllowLauncherHide'){
                        ConfigManager.setAllowLauncherHide(v.checked)
                    } else if(cVal === 'AllowIPProtection'){
                        ConfigManager.setAllowIPProtection(v.checked)
                    }
                }
            } else if(v.tagName === 'DIV'){
                if(v.classList.contains('rangeSlider')){
                    // Special Conditions
                    if(cVal === 'MinRAM' || cVal === 'MaxRAM'){
                        let val = Number(v.getAttribute('value'))
                        if(val%1 > 0){
                            val = val*1024 + 'M'
                        } else {
                            val = val + 'G'
                        }

                        sFnOpts.push(val)
                        sFn.apply(null, sFnOpts)
                    } else {
                        sFnOpts.push(v.getAttribute('value'))
                        sFn.apply(null, sFnOpts)
                    }
                }
            }
        }
    })
}

let selectedSettingsTab = 'settingsTabAccount'

/**
 * Modify the settings container UI when the scroll threshold reaches
 * a certain poin.
 * 
 * @param {UIEvent} e The scroll event.
 */
function settingsTabScrollListener(e){
    if(e.target.scrollTop > Number.parseFloat(getComputedStyle(e.target.firstElementChild).marginTop)){
        document.getElementById('settingsContainer').setAttribute('scrolled', '')
    } else {
        document.getElementById('settingsContainer').removeAttribute('scrolled')
    }
}

/**
 * Bind functionality for the settings navigation items.
 */
function setupSettingsTabs(){
    Array.from(document.getElementsByClassName('settingsNavItem')).map((val) => {
        if(val.hasAttribute('rSc')){
            val.onclick = () => {
                settingsNavItemListener(val)
            }
        }
    })
}

/**
 * Settings nav item onclick lisener. Function is exposed so that
 * other UI elements can quickly toggle to a certain tab from other views.
 * 
 * @param {Element} ele The nav item which has been clicked.
 * @param {boolean} fade Optional. True to fade transition.
 */
function settingsNavItemListener(ele, fade = true){
    if(ele.hasAttribute('selected')){
        return
    }
    const navItems = document.getElementsByClassName('settingsNavItem')
    for(let i=0; i<navItems.length; i++){
        if(navItems[i].hasAttribute('selected')){
            navItems[i].removeAttribute('selected')
        }
    }
    ele.setAttribute('selected', '')
    let prevTab = selectedSettingsTab
    selectedSettingsTab = ele.getAttribute('rSc')

    document.getElementById(prevTab).onscroll = null
    document.getElementById(selectedSettingsTab).onscroll = settingsTabScrollListener

    if(fade){
        $(`#${prevTab}`).fadeOut(250, () => {
            $(`#${selectedSettingsTab}`).fadeIn({
                duration: 250,
                start: () => {
                    settingsTabScrollListener({
                        target: document.getElementById(selectedSettingsTab)
                    })
                }
            })
        })
    } else {
        $(`#${prevTab}`).hide(0, () => {
            $(`#${selectedSettingsTab}`).show({
                duration: 0,
                start: () => {
                    settingsTabScrollListener({
                        target: document.getElementById(selectedSettingsTab)
                    })
                }
            })
        })
    }
}

const settingsNavDone = document.getElementById('settingsNavDone')

/**
 * Set if the settings save (done) button is disabled.
 * 
 * @param {boolean} v True to disable, false to enable.
 */
function settingsSaveDisabled(v){
    settingsNavDone.disabled = v
}

function fullSettingsSave() {
    saveSettingsValues()
    saveLanguageSettings()
    saveStartupVersionSettings()
    ConfigManager.save()
}

/* Closes the settings view and saves all data. */
settingsNavDone.onclick = () => leaveSettings()

/** Saves the settings and goes back to the main screen. False when the player stays for unsaved skin changes. */
async function leaveSettings(){
    if(!await leaveSkin()) return false
    fullSettingsSave()
    switchView(getCurrentView(), VIEWS.landing)
    return true
}

/**
 * Account Management Tab
 */

const msftLoginLogger = LoggerUtil.getLogger('Microsoft Login')
const pcLoginLogger = LoggerUtil.getLogger('PlayClan Login')
const msftLogoutLogger = LoggerUtil.getLogger('Microsoft Logout')

// Bind the add microsoft account button.
document.getElementById('settingsAddMicrosoftAccount').onclick = async (e) => {
    if(!await leaveSkin()) return
    switchView(getCurrentView(), VIEWS.waiting, 500, 500, () => {
        ipcRenderer.send(MSFT_OPCODE.OPEN_LOGIN, VIEWS.settings, VIEWS.settings)
    })
}

// Bind the add playclan account button.
document.getElementById('settingsAddPlayClanAccount').onclick = (e) => {
    loginOptionsViewOnLoginCancel = VIEWS.settings
    switchView(getCurrentView(), VIEWS.waitingpc, 500, 500, () => {
        ipcRenderer.send(PC_OPCODE.OPEN_LOGIN, VIEWS.settings, VIEWS.settings)
    })
}

// Reasons a sign-in fails that the player can act on. Anything else gets the general message.
const SIGN_IN_ERRORS = {
    [MicrosoftErrorCode.NO_PROFILE]: 'noProfile',
    [MicrosoftErrorCode.NO_XBOX_ACCOUNT]: 'noXboxAccount',
    [MicrosoftErrorCode.XBL_BANNED]: 'xboxBanned',
    [MicrosoftErrorCode.UNDER_18]: 'childAccount'
}

// Bind reply for Microsoft Login.
ipcRenderer.on(MSFT_OPCODE.REPLY_LOGIN, (_, ...arguments_) => {
    if (arguments_[0] === MSFT_REPLY_TYPE.ERROR) {

        const viewOnClose = arguments_[2]
        console.log(arguments_)
        switchView(getCurrentView(), viewOnClose, 500, 500, () => {

            if(arguments_[1] === MSFT_ERROR.NOT_FINISHED) {
                // User cancelled.
                msftLoginLogger.info('Login cancelled by user.')
                return
            }

            // Unexpected error.
            setOverlayContent(
                Lang.queryJS('settings.errorHeader'),
                Lang.queryJS('settings.errorMicrosoftLogin'),
                Lang.queryJS('settings.ok')
            )
            setOverlayExtras({ tone: 'error' })
            setOverlayHandler(() => {
                toggleOverlay(false)
            })
            toggleOverlay(true)
        })
    } else if(arguments_[0] === MSFT_REPLY_TYPE.SUCCESS) {
        const queryMap = arguments_[1]
        const viewOnClose = arguments_[2]

        // Error from request to Microsoft.
        if (Object.prototype.hasOwnProperty.call(queryMap, 'error')) {
            switchView(getCurrentView(), viewOnClose, 500, 500, () => {
                // TODO Dont know what these errors are. Just show them I guess.
                // This is probably if you messed up the app registration with Azure.      
                let error = Lang.queryJS('settings.accessDenied') // Error might be 'access_denied' ?
                let errorDesc = Lang.queryJS('settings.accessDeniedDesc')
                console.log('Error getting authCode, is Azure application registered correctly?')
                console.log(error)
                console.log(errorDesc)
                console.log('Full query map: ', queryMap)
                setOverlayContent(
                    error,
                    errorDesc,
                    Lang.queryJS('settings.ok')
                )
                setOverlayExtras({ tone: 'error' })
                setOverlayHandler(() => {
                    toggleOverlay(false)
                })
                toggleOverlay(true)

            })
        } else {

            msftLoginLogger.info('Acquired authCode, proceeding with authentication.')

            const authCode = queryMap.code
            AuthManager.addMicrosoftAccount(authCode).then(value => {
                updateSelectedAccount(value)
                switchView(getCurrentView(), viewOnClose, 500, 500, async () => {
                    await prepareSettings()
                })
            })
                .catch((displayableError) => {

                    let actualDisplayableError
                    if(isDisplayableError(displayableError)) {
                        msftLoginLogger.error('Error while logging in.', displayableError)
                        actualDisplayableError = displayableError
                    } else {
                        // Uh oh.
                        msftLoginLogger.error('Unhandled error during login.', displayableError)
                        const reason = SIGN_IN_ERRORS[displayableError.code]
                        actualDisplayableError = {
                            title: Lang.queryJS(reason ? `settings.${reason}Title` : 'login.errorTitle'),
                            desc: Lang.queryJS(reason ? `settings.${reason}Desc` : 'login.errorDesc')
                        }
                    }

                    switchView(getCurrentView(), viewOnClose, 500, 500, () => {
                        setOverlayContent(actualDisplayableError.title, actualDisplayableError.desc, Lang.queryJS('login.tryAgain'))
                        setOverlayExtras({ tone: 'error' })
                        setOverlayHandler(() => {
                            toggleOverlay(false)
                        })
                        toggleOverlay(true)
                    })
                })
        }
    }
})

// Bind reply for PlayClan Login.
ipcRenderer.on(PC_OPCODE.REPLY_LOGIN, (_, ...arguments_) => {
    if (arguments_[0] === PC_REPLY_TYPE.ERROR) {

        const viewOnClose = arguments_[2]
        console.log(arguments_)
        switchView(getCurrentView(), viewOnClose, 500, 500, () => {

            if(arguments_[1] === PC_ERROR.NOT_FINISHED) {
                // User cancelled.
                msftLoginLogger.info('Login cancelled by user.')
                return
            }

            // Unexpected error.
            setOverlayContent(
                Lang.queryJS('settings.errorHeader'),
                Lang.queryJS('settings.errorPlayClanLogin'),
                Lang.queryJS('settings.ok')
            )
            setOverlayExtras({ tone: 'error' })
            setOverlayHandler(() => {
                toggleOverlay(false)
            })
            toggleOverlay(true)
        })
    } else if(arguments_[0] === PC_REPLY_TYPE.SUCCESS) {
        const queryMap = arguments_[1]
        const viewOnClose = arguments_[2]

        pcLoginLogger.info('Acquired authCode, proceeding with authentication.')

        const authCode = queryMap.token
        AuthManager.addPlayClanAccount(authCode).then(value => {
            updateSelectedAccount(value)
            switchView(getCurrentView(), viewOnClose, 500, 500, async () => {
                await prepareSettings()
            })
        })
            .catch((displayableError) => {

                let actualDisplayableError
                if(isDisplayableError(displayableError)) {
                    pcLoginLogger.error('Error while logging in.', displayableError)
                    actualDisplayableError = displayableError
                } else {
                    // Uh oh.
                    pcLoginLogger.error('Unhandled error during login.', displayableError)
                    actualDisplayableError = {
                        title: Lang.queryJS('login.errorTitle'),
                        desc: Lang.queryJS('login.errorDesc')
                    }
                }

                switchView(getCurrentView(), viewOnClose, 500, 500, () => {
                    setOverlayContent(actualDisplayableError.title, actualDisplayableError.desc, Lang.queryJS('login.tryAgain'))
                    setOverlayExtras({ tone: 'error' })
                    setOverlayHandler(() => {
                        toggleOverlay(false)
                    })
                    toggleOverlay(true)
                })
            })
    }
})

/**
 * Bind functionality for the account selection buttons. If another account
 * is selected, the UI of the previously selected account will be updated.
 */
function bindAuthAccountSelect(){
    Array.from(document.getElementsByClassName('settingsAuthAccountSelect')).map((val) => {
        val.onclick = async (e) => {
            if(val.hasAttribute('selected')){
                return
            }
            if(!await leaveSkin()) return
            const selectBtns = document.getElementsByClassName('settingsAuthAccountSelect')
            for(let i=0; i<selectBtns.length; i++){
                if(selectBtns[i].hasAttribute('selected')){
                    selectBtns[i].removeAttribute('selected')
                    selectBtns[i].innerHTML = Lang.queryJS('settings.selectAccount')
                }
            }
            val.setAttribute('selected', '')
            val.innerHTML = Lang.queryJS('settings.selectedAccount')
            setSelectedAccount(val.closest('.settingsAuthAccount').getAttribute('uuid'))
            prepareSkin()
        }
    })
}

/**
 * Bind functionality for the log out button. If the logged out account was
 * the selected account, another account will be selected and the UI will
 * be updated accordingly.
 */
function bindAuthAccountLogOut(){
    Array.from(document.getElementsByClassName('settingsAuthAccountLogOut')).map((val) => {
        val.onclick = async (e) => {
            if(val.closest('.settingsAuthAccount').getAttribute('uuid') === ConfigManager.getSelectedAccount()?.uuid && !await leaveSkin()) return
            let isLastAccount = false
            if(Object.keys(ConfigManager.getAuthAccounts()).length === 1){
                isLastAccount = true
                setOverlayContent(
                    Lang.queryJS('settings.logOutLastAccountHeader'),
                    Lang.queryJS('settings.logOutLastAccount'),
                    Lang.queryJS('settings.logOutLastAccountConfirm'),
                    Lang.queryJS('settings.cancel')
                )
                setOverlayExtras({ tone: 'warning' })
                setOverlayHandler(() => {
                    processLogOut(val, isLastAccount)
                    toggleOverlay(false)
                })
                setDismissHandler(() => {
                    toggleOverlay(false)
                })
                toggleOverlay(true, true)
            } else {
                processLogOut(val, isLastAccount)
            }
            
        }
    })
}

let msAccDomElementCache
/**
 * Process a log out.
 * 
 * @param {Element} val The log out button element.
 * @param {boolean} isLastAccount If this logout is on the last added account.
 */
async function processLogOut(val, isLastAccount){
    const parent = val.closest('.settingsAuthAccount')
    const uuid = parent.getAttribute('uuid')
    const prevSelAcc = ConfigManager.getSelectedAccount()
    const targetAcc = ConfigManager.getAuthAccount(uuid)
    if(targetAcc.type === 'microsoft') {
        msAccDomElementCache = parent
        switchView(getCurrentView(), VIEWS.waiting, 500, 500, () => {
            ipcRenderer.send(MSFT_OPCODE.OPEN_LOGOUT, uuid, isLastAccount)
        })
    } else if(targetAcc.type === 'playclan') {
        AuthManager.removePlayClanAccount(uuid).then(() => {
            if(!isLastAccount && uuid === prevSelAcc.uuid){
                const selAcc = ConfigManager.getSelectedAccount()
                refreshAuthAccountSelected(selAcc.uuid)
                updateSelectedAccount(selAcc)
                validateSelectedAccount()
            }
            if(isLastAccount) {
                loginOptionsCancelEnabled(false)
                loginOptionsViewOnLoginSuccess = VIEWS.settings
                loginOptionsViewOnLoginCancel = VIEWS.loginOptions
                switchView(getCurrentView(), VIEWS.loginOptions)
            }
        })
        $(parent).fadeOut(250, () => {
            parent.remove()
        })
    }
}

// Bind reply for Microsoft Logout.
ipcRenderer.on(MSFT_OPCODE.REPLY_LOGOUT, (_, ...arguments_) => {
    if (arguments_[0] === MSFT_REPLY_TYPE.ERROR) {
        switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {

            if(arguments_.length > 1 && arguments_[1] === MSFT_ERROR.NOT_FINISHED) {
                // User cancelled.
                msftLogoutLogger.info('Logout cancelled by user.')
                return
            }

            // Unexpected error.
            setOverlayContent(
                Lang.queryJS('settings.errorHeader'),
                Lang.queryJS('settings.errorMicrosoftLogout'),
                Lang.queryJS('settings.ok')
            )
            setOverlayExtras({ tone: 'error' })
            setOverlayHandler(() => {
                toggleOverlay(false)
            })
            toggleOverlay(true)
        })
    } else if(arguments_[0] === MSFT_REPLY_TYPE.SUCCESS) {
        
        const uuid = arguments_[1]
        const isLastAccount = arguments_[2]
        const prevSelAcc = ConfigManager.getSelectedAccount()

        msftLogoutLogger.info('Logout Successful. uuid:', uuid)
        
        AuthManager.removeMicrosoftAccount(uuid)
            .then(() => {
                if(!isLastAccount && uuid === prevSelAcc.uuid){
                    const selAcc = ConfigManager.getSelectedAccount()
                    refreshAuthAccountSelected(selAcc.uuid)
                    updateSelectedAccount(selAcc)
                    validateSelectedAccount()
                }
                if(isLastAccount) {
                    loginOptionsCancelEnabled(false)
                    loginOptionsViewOnLoginSuccess = VIEWS.settings
                    loginOptionsViewOnLoginCancel = VIEWS.loginOptions
                    switchView(getCurrentView(), VIEWS.loginOptions)
                }
                if(msAccDomElementCache) {
                    msAccDomElementCache.remove()
                    msAccDomElementCache = null
                }
            })
            .finally(() => {
                if(!isLastAccount) {
                    switchView(getCurrentView(), VIEWS.settings, 500, 500)
                }
            })

    }
})

/**
 * Refreshes the status of the selected account on the auth account
 * elements.
 * 
 * @param {string} uuid The UUID of the new selected account.
 */
function refreshAuthAccountSelected(uuid){
    Array.from(document.getElementsByClassName('settingsAuthAccount')).map((val) => {
        const selBtn = val.getElementsByClassName('settingsAuthAccountSelect')[0]
        if(uuid === val.getAttribute('uuid')){
            selBtn.setAttribute('selected', '')
            selBtn.innerHTML = Lang.queryJS('settings.selectedAccount')
        } else {
            if(selBtn.hasAttribute('selected')){
                selBtn.removeAttribute('selected')
            }
            selBtn.innerHTML = Lang.queryJS('settings.selectAccount')
        }
    })
    prepareSkin()
}

const settingsCurrentMicrosoftAccounts = document.getElementById('settingsCurrentMicrosoftAccounts')
const settingsCurrentPlayClanAccounts = document.getElementById('settingsCurrentPlayClanAccounts')

function convertSecondsToTime(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = seconds % 60;
  
    return `${hours} ${Lang.queryJS('shop.hour')} ${minutes} ${Lang.queryJS('shop.minute')}`
  }

function formatAccountDate(iso){
    const date = new Date(iso)
    return iso && !isNaN(date) ? date.toLocaleDateString(ConfigManager.getLanguage().replace('_', '-')) : null
}

// The extra facts on a Microsoft account card. The name is also the label's language key.
const ACCOUNT_DETAIL_ROWS = {
    skinModel: d => d.skinModel && Lang.queryJS(d.skinModel === 'SLIM' ? 'settings.skinSlim' : 'settings.skinClassic'),
    cape: d => d.cape === '' ? Lang.queryJS('settings.noCape') : d.cape,
    profileCreated: d => formatAccountDate(d.createdAt),
    nameChanged: d => d.createdAt && (formatAccountDate(d.nameChangedAt) ?? Lang.queryJS('settings.neverChanged')),
    nameChange: d => d.nameChangeAllowed != null && Lang.queryJS(d.nameChangeAllowed ? 'settings.nameChangeOpen' : 'settings.nameChangeClosed')
}

const accountPicture = account => `https://mc-heads.net/body/${AuthManager.pictureId(account)}/60`

function showAccountDetails(card, details = {}){
    for(const [name, text] of Object.entries(ACCOUNT_DETAIL_ROWS)) {
        // textContent, as the cape name comes from the network.
        card.querySelector(`[data-detail="${name}"]`).textContent = text(details) || '-'
    }
}

/**
 * Add auth account elements for each one stored in the authentication database.
 */
function populateAuthAccounts(){
    const authAccounts = ConfigManager.getAuthAccounts()
    const authKeys = Object.keys(authAccounts)
    if(authKeys.length === 0){
        return
    }
    const selectedUUID = ConfigManager.getSelectedAccount().uuid

    let microsoftAuthAccountStr = ''
    let playclanAuthAccountStr = ''

    authKeys.forEach((val) => {
        const acc = authAccounts[val]

        let accHtml = ""

        if (acc.type === 'playclan') {
            accHtml = `<div class="settingsAuthAccount" uuid="${acc.uuid}">
                <div class="settingsAuthAccountLeft">
                    <img class="settingsAuthAccountImage" alt="${acc.displayName}" src="https://playclan.net/skin/resources/server/skinRender.php?format=png&headOnly=false&vr=-25&hr=45&displayHair=true&user=${acc.displayName}&time=${Date.now()}">
                </div>
                <div class="settingsAuthAccountRight">
                    <div class="settingsAuthAccountDetails">
                        <div class="settingsAuthAccountDetailPane">
                            <div class="settingsAuthAccountDetailTitle">${Lang.queryJS('settings.playername')}</div>
                            <div class="settingsAuthAccountDetailValue">${acc.displayName}</div>
                        </div>
                        <div class="settingsAuthAccountDetailPane">
                            <div class="settingsAuthAccountDetailTitle">${Lang.queryJS('settings.expiry')}</div>
                            <div class="settingsAuthAccountDetailValue">${acc.accessExpires}</div>
                        </div>
                    </div>
                    <div class="settingsAuthAccountActions">
                        <button class="settingsAuthAccountSelect" ${selectedUUID === acc.uuid ? 'selected>' + Lang.queryJS('settings.selectedAccount') : '>' + Lang.queryJS('settings.selectAccount')}</button>
                        <div class="settingsAuthAccountWrapper">
                            <button class="settingsAuthAccountLogOut">${Lang.queryJS('settings.logout')}</button>
                        </div>
                    </div>
                </div>
            </div>`
        } else {
            accHtml = `<div class="settingsAuthAccount" uuid="${acc.uuid}">
                <div class="settingsAuthAccountLeft">
                    <img class="settingsAuthAccountImage" alt="${acc.displayName}" src="${accountPicture(acc)}">
                </div>
                <div class="settingsAuthAccountRight">
                    <div class="settingsAuthAccountDetails settingsAuthAccountDetailsGrid">
                        <div class="settingsAuthAccountDetailPane">
                            <div class="settingsAuthAccountDetailTitle">${Lang.queryJS('settings.playername')}</div>
                            <div class="settingsAuthAccountDetailValue">${acc.displayName}</div>
                        </div>
                        ${Object.keys(ACCOUNT_DETAIL_ROWS).map(name => `<div class="settingsAuthAccountDetailPane">
                            <div class="settingsAuthAccountDetailTitle">${Lang.queryJS('settings.' + name)}</div>
                            <div class="settingsAuthAccountDetailValue" data-detail="${name}"></div>
                        </div>`).join('')}
                        <div class="settingsAuthAccountDetailPane settingsAuthAccountDetailWide">
                            <div class="settingsAuthAccountDetailTitle">${Lang.queryJS('settings.uuid')}</div>
                            <div class="settingsAuthAccountDetailValue">${acc.uuid.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')}</div>
                        </div>
                    </div>
                    <div class="settingsAuthAccountActions">
                        <button class="settingsAuthAccountSelect" ${selectedUUID === acc.uuid ? 'selected>' + Lang.queryJS('settings.selectedAccount') : '>' + Lang.queryJS('settings.selectAccount')}</button>
                        <div class="settingsAuthAccountWrapper">
                            <button class="settingsAuthAccountLogOut">${Lang.queryJS('settings.logout')}</button>
                        </div>
                    </div>
                </div>
            </div>`
        }

        if(acc.type === 'microsoft') {
            microsoftAuthAccountStr += accHtml
        } else if(acc.type === 'playclan') {
            playclanAuthAccountStr += accHtml
        }

    })

    settingsCurrentMicrosoftAccounts.innerHTML = microsoftAuthAccountStr
    settingsCurrentPlayClanAccounts.innerHTML = playclanAuthAccountStr

    for(const card of settingsCurrentMicrosoftAccounts.children) {
        const account = ConfigManager.getAuthAccount(card.getAttribute('uuid'))
        showAccountDetails(card, account.details)
        AuthManager.fetchMicrosoftAccountDetails(account)
            .then(details => {
                showAccountDetails(card, details)
                if(ConfigManager.getSelectedAccount()?.uuid === account.uuid) return prepareSkin()
            })
    }
}

/**
 * Prepare the accounts tab for display.
 */
function prepareAccountsTab() {
    populateAuthAccounts()
    bindAuthAccountSelect()
    bindAuthAccountLogOut()
    prepareSkin()
}

/**
 * Minecraft Tab
 */

/**
  * Disable decimals, negative signs, and scientific notation.
  */
document.getElementById('settingsGameWidth').addEventListener('keydown', (e) => {
    if(/^[-.eE]$/.test(e.key)){
        e.preventDefault()
    }
})
document.getElementById('settingsGameHeight').addEventListener('keydown', (e) => {
    if(/^[-.eE]$/.test(e.key)){
        e.preventDefault()
    }
})

/**
 * Make a button open a folder on click and accept files dropped on it.
 * 
 * @param {HTMLButtonElement} button The button.
 * @param {() => string} folder Returns the folder to open.
 * @param {(files: FileList) => any} onDrop Handles the dropped files.
 */
function bindFolderDropButton(button, folder, onDrop){
    button.onclick = () => {
        const p = folder()
        DropinModUtil.validateDir(p)
        shell.openPath(p)
    }
    button.ondragenter = e => {
        e.dataTransfer.dropEffect = 'move'
        button.setAttribute('drag', '')
        e.preventDefault()
    }
    button.ondragover = e => {
        e.preventDefault()
    }
    button.ondragleave = () => {
        button.removeAttribute('drag')
    }
    button.ondrop = async e => {
        button.removeAttribute('drag')
        e.preventDefault()
        await onDrop(e.dataTransfer.files)
    }
}

// F5 rereads the files of the open tab.
document.addEventListener('keydown', async (e) => {
    if(getCurrentView() === VIEWS.settings && e.key === 'F5'){
        if(selectedSettingsTab === 'settingsTabMods'){
            await refreshModsTab()
        } else if(selectedSettingsTab === 'settingsTabPacks'){
            await refreshPacksTab()
        } else if(selectedSettingsTab === 'settingsTabScreenshots'){
            await prepareGallery()
        }
    }
    if(getCurrentView() === VIEWS.settings){
        // With a dialog open, Escape closes the dialog only. This listener runs before the dialog's own.
        if(e.key === 'Escape' && !isOverlayVisible() && document.getElementById('screenshotViewer').hidden){
            leaveSettings()
        }
    }
})

// Copy settings from another version.

/**
 * List the other versions that have settings to copy into the selected one.
 */
async function prepareCopySettings(){
    const dist = await DistroAPI.getDistribution()
    const target = dist.getServerById(ConfigManager.getSelectedServer())
    const sources = dist.servers.filter(serv => serv !== target && DropinModUtil.hasGameSettings(path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id)))
    document.getElementById('settingsCopySelected').textContent = Lang.queryJS(sources.length ? 'settings.copyChoose' : 'settings.copyNone')
    document.getElementById('settingsCopyOptions').replaceChildren(...sources.map(source => {
        const option = document.createElement('div')
        option.textContent = source.rawServer.name
        option.onclick = () => {
            closeSettingsSelect()
            confirmCopySettings(source, target)
        }
        return option
    }))
}

function confirmCopySettings(source, target){
    const title = Lang.queryJS('settings.copyTitle')
    const names = { source: source.rawServer.name, target: target.rawServer.name }
    const version = serv => ({
        dir: path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id),
        fabric: CustomVersions.usesIris(serv),
        shipped: new Set(serv.modules.map(mdl => mdl.rawModule.artifact?.path))
    })
    const from = version(source), to = version(target)
    const tell = (message, extras) => {
        setOverlayContent(title, message, Lang.queryJS('settings.ok'))
        setOverlayExtras(extras)
        setOverlayHandler(null)
        toggleOverlay(true)
    }
    // Minecraft writes its options when it closes, over whatever was copied.
    const running = () => isGameRunning || DropinModUtil.isGameAlive(from.dir) || DropinModUtil.isGameAlive(to.dir)
    if(running()) return tell(Lang.queryJS('settings.copyGameRunning'), { tone: 'warning' })
    setOverlayContent(title, Lang.queryJS('settings.copyConfirm'), Lang.queryJS('settings.copyButton'), Lang.queryJS('landing.cancel'))
    setOverlayExtras({
        items: [[Lang.queryJS('settings.copyFrom'), names.source], [Lang.queryJS('settings.copyTo'), names.target]],
        option: Lang.queryJS('settings.copyPacks')
    })
    setOverlayHandler(async () => {
        const packs = isOverlayOptionTicked()
        // Waiting behind a download would lock the window until it ends.
        if(pendingChanges) return tell(Lang.queryJS('settings.waitForDownloads'), { tone: 'warning' })
        // The game may have started while the question was open.
        if(running()) return tell(Lang.queryJS('settings.copyGameRunning'), { tone: 'warning' })
        setOverlayContent(title, Lang.queryJS('settings.copying'), Lang.queryJS('settings.ok'))
        setOverlayExtras({ busy: true })
        toggleOverlay(true)
        let message, extras
        try {
            const count = await changeMods(() => DropinModUtil.copyGameSettings(from, to, packs))
            message = Lang.queryJS(packs ? 'settings.copyDonePacks' : 'settings.copyDone', { ...names, count })
            extras = { tone: 'success' }
        } catch(err) {
            console.error('Could not copy game settings', err)
            message = Lang.queryJS('settings.copyFailed')
            extras = { tone: 'error', detail: err.message.split(',')[0] }
        }
        await refreshPacksTab()
        // Another dialog may have replaced and closed the one that said copying.
        tell(message, extras)
    })
    setDismissHandler(null)
    toggleOverlay(true, true)
}

// A version brought over from another launcher can have its own window and environment.

function prepareOwnLaunch(){
    const id = ConfigManager.getSelectedServer()
    const items = launchItems(ConfigManager.getLaunchOverrides(id))
    document.getElementById('settingsOwnLaunch').hidden = items.length === 0
    document.getElementById('settingsOwnLaunchItems').textContent = items.map(([label, value]) => `${label}: ${value}`).join(' \u00b7 ')
    document.getElementById('settingsOwnLaunchClear').onclick = () => {
        ConfigManager.clearLaunchOverrides(id)
        prepareOwnLaunch()
    }
}

// Play time.

/** Counts the games that closed while the launcher was not running. */
function settlePlayTime(){
    const root = ConfigManager.getInstanceDirectory()
    if(!fs.existsSync(root)) return
    for(const entry of fs.readdirSync(root, { withFileTypes: true })){
        if(entry.isDirectory()) ConfigManager.addPlayTime(entry.name, DropinModUtil.takePlayTime(path.join(root, entry.name)))
    }
}

function playTimeText(seconds){
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor(seconds % 3600 / 60)
    return Lang.queryJS(hours ? 'settings.playHours' : 'settings.playMinutes', { hours, minutes })
}

function preparePlayTime(){
    const id = ConfigManager.getSelectedServer()
    document.getElementById('settingsPlayTime').textContent = Lang.queryJS('settings.playTime', {
        version: playTimeText(id ? ConfigManager.getPlayTime(id) : 0),
        total: playTimeText(ConfigManager.getPlayTime())
    })
}

// Import from the official Minecraft Launcher, offered only when it has something.

async function prepareImport(){
    document.getElementById('settingsImportContainer').hidden = !await DropinModUtil.hasSomethingToImport(DropinModUtil.officialMinecraftDir())
}

/** Offers to bring what is in a game folder into the selected version. */
async function importFrom(dir, title){
    const dist = await DistroAPI.getDistribution()
    const target = dist.getServerById(ConfigManager.getSelectedServer())
    const instanceDir = selectedInstanceDir()
    const why = savesBusy(instanceDir)
    if(why) return tellSettings(title, Lang.queryJS(why), { tone: 'warning' })
    const answer = await askToBring(dist, { id: null, dir }, target, {
        title,
        content: Lang.queryJS('settings.importContent', { target: target.rawServer.name }),
        yes: Lang.queryJS('settings.importYes'),
        no: Lang.queryJS('landing.cancel')
    })
    if(answer !== 'copied') return
    // Start does not need to offer it again.
    bringOverAnswered.add(target.rawServer.id)
    // The game folder exists now, and there may be worlds in it.
    await refreshPacksTab()
    tellSettings(title, Lang.queryJS('settings.imported', { target: target.rawServer.name }), { tone: 'success' })
}

document.getElementById('settingsImportButton').onclick = () => importFrom(DropinModUtil.officialMinecraftDir(), Lang.queryJS('settings.importTitle'))

document.getElementById('settingsImportAppButton').onclick = async e => {
    const button = e.currentTarget
    // An import that runs already has the form.
    if(packInstall) return toggleServerSelection(true)
    button.disabled = true
    try {
        await prepareServerSelectionList()
        // Where Back leads from the form.
        showVersionPane('custom')
        await openInstances(true)
    } finally {
        button.disabled = false
    }
}

document.getElementById('settingsImportFolderButton').onclick = async () => {
    const title = Lang.queryJS('settings.importFolderTitle')
    const { filePaths: [picked] } = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), {
        // The folders of other launchers are often hidden ones.
        properties: ['openDirectory', 'showHiddenFiles'],
        defaultPath: path.dirname(DropinModUtil.officialMinecraftDir())
    })
    if(!picked) return
    const dir = await DropinModUtil.findGameFolder(picked)
    if(!dir) return tellSettings(title, Lang.queryJS('settings.importFolderNone'), { tone: 'warning', detail: picked })
    const own = selectedInstanceDir()
    if(fs.existsSync(own) && fs.realpathSync(own) === fs.realpathSync(dir)) return tellSettings(title, Lang.queryJS('settings.importFolderSame'), { tone: 'warning' })
    await importFrom(dir, title)
}

// World backup.

// Kept when the player has asked for old ones to be cleared.
const BACKUPS_KEPT = 5

const selectedInstanceDir = () => path.join(ConfigManager.getInstanceDirectory(), ConfigManager.getSelectedServer())

function tellSettings(title, message, extras){
    setOverlayContent(title, message, Lang.queryJS('settings.ok'))
    setOverlayHandler(null)
    setOverlayExtras(extras)
    toggleOverlay(true)
}

/** Why saves cannot be touched right now, if they cannot. */
function savesBusy(instanceDir){
    // An open world would be copied half-written.
    if(isGameRunning || DropinModUtil.isGameAlive(instanceDir)) return 'settings.backupGameRunning'
    return pendingChanges ? 'settings.waitForDownloads' : null
}

const fileSize = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB`
    : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB`
        : `${Math.ceil(bytes / 1e3)} KB`

/** "2026-12-27_11-15-30" as the player writes dates. */
function backupDate(name){
    const [day, time] = name.split('_')
    const date = new Date(`${day}T${time.replaceAll('-', ':')}`)
    return date.toLocaleString(ConfigManager.getLanguage().replace('_', '-'), { dateStyle: 'medium', timeStyle: 'short' })
}

let backupListDrawn = 0

async function prepareBackupList(){
    const list = document.getElementById('settingsBackupList')
    const generation = ++backupListDrawn
    const backups = await DropinModUtil.listBackups(selectedInstanceDir())
    if(generation !== backupListDrawn) return
    list.replaceChildren(...backups.map(backup => {
        const date = backupDate(backup.name)
        const restore = modButton(Lang.queryJS('settings.restore'), () => askRestore(backup))
        restore.disabled = backup.worlds.length === 0
        const remove = modButton(Lang.queryJS('settings.deleteBackup'), () => askDeleteBackup(backup))
        return el('div', { className: 'settingsBackupRow' },
            el('div', { className: 'modMain' },
                el('span', { className: 'modName', textContent: backup.auto ? `${date} \u00b7 ${Lang.queryJS('settings.backupAuto')}` : date }),
                el('span', { className: 'modSub', textContent: `${backup.worlds.join(', ')} \u00b7 ${fileSize(backup.size)}`, title: backup.worlds.join(', ') })),
            restore, remove)
    }))
}

function askRestore(backup){
    const title = Lang.queryJS('settings.restoreTitle')
    const instanceDir = selectedInstanceDir()
    setOverlayContent(title, Lang.queryJS('settings.restoreContent'), Lang.queryJS('settings.restore'), Lang.queryJS('landing.cancel'))
    setOverlayExtras({ choices: backup.worlds.map(world => ({ value: world, label: world })), chosen: backup.worlds[0] })
    setOverlayHandler(async () => {
        const world = overlayChoice()
        const why = savesBusy(instanceDir)
        if(why) return tellSettings(title, Lang.queryJS(why), { tone: 'warning' })
        tellSettings(title, Lang.queryJS('settings.restoring'), { busy: true })
        try {
            const name = await changeMods(() => DropinModUtil.restoreWorld(instanceDir, backup.name, world))
            drawContinue()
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
        await prepareBackupList()
    })
    setDismissHandler(null)
    toggleOverlay(true, true)
}

document.getElementById('settingsBackupButton').onclick = async () => {
    const title = Lang.queryJS('settings.backupTitle')
    const instanceDir = selectedInstanceDir()
    const why = savesBusy(instanceDir)
    if(why) return tellSettings(title, Lang.queryJS(why), { tone: 'warning' })

    try {
        const count = await DropinModUtil.countWorlds(instanceDir)
        if(count === 0) return tellSettings(title, Lang.queryJS('settings.backupNone'))

        tellSettings(title, Lang.queryJS('settings.backupWorking'), { busy: true })
        const folder = await changeMods(async () => {
            const made = await DropinModUtil.backupWorlds(instanceDir)
            if(ConfigManager.getPruneBackups()){
                // To the trash, so a backup cleared this way can still be had back.
                for(const old of (await DropinModUtil.listBackups(instanceDir)).filter(backup => !backup.auto).slice(BACKUPS_KEPT)){
                    await DropinModUtil.trash(old.dir).catch(err => console.warn('Could not clear an old backup', err))
                }
            }
            return made
        })
        await prepareBackupList()

        setOverlayContent(title, Lang.queryJS('settings.backupDone'), Lang.queryJS('settings.backupOpen'), Lang.queryJS('settings.ok'))
        setOverlayExtras({ tone: 'success', items: [[Lang.queryJS('settings.backupCount'), count]] })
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

// Downloaded maps.

/** Finds the worlds in zips or folders and offers to add them to the selected version. */
async function offerMaps(sources){
    const title = Lang.queryJS('settings.mapTitle')
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    if(!serv) return tellSettings(title, Lang.queryJS('settings.mapNoVersion'), { tone: 'warning' })
    // A launch has questions of its own, and they would take the place of these.
    if(document.getElementById('launch_details').style.display === 'flex') return tellSettings(title, Lang.queryJS('settings.mapLaunching'), { tone: 'warning' })
    const { id, name, minecraftVersion } = serv.rawServer
    tellSettings(title, Lang.queryJS('settings.mapReading'), { busy: true })
    let worlds
    try {
        worlds = (await Promise.all(sources.map(DropinModUtil.findWorlds))).flat()
        if(worlds.length === 0) return tellSettings(title, Lang.queryJS('settings.mapNone'), { tone: 'warning' })
    } catch(err) {
        console.error('Could not read the map', err)
        return tellSettings(title, Lang.queryJS('settings.mapNone'), { tone: 'error', detail: err.message.split(',')[0] })
    }
    // Snapshots have names that cannot be compared.
    const madeFor = [...new Set(worlds.map(world => world.minecraft).filter(Boolean))]
    const newer = madeFor.some(made => /^\d+(\.\d+)+$/.test(made) && !mcVersionAtLeast(made, minecraftVersion))
    const worldRow = [Lang.queryJS('settings.mapWorld'), worlds.map(world => world.title).join(', ')]
    const intoRow = [Lang.queryJS('settings.mapInto'), name]
    setOverlayContent(title, Lang.queryJS(newer ? 'settings.mapNewer' : 'settings.mapContent'), Lang.queryJS('settings.mapAdd'), Lang.queryJS('landing.cancel'))
    setOverlayExtras({
        tone: newer ? 'warning' : 'info',
        items: [
            worldRow,
            ...(madeFor.length ? [[Lang.queryJS('settings.mapMadeFor'), madeFor.join(', ')]] : []),
            [Lang.queryJS('settings.mapSize'), fileSize(worlds.reduce((sum, { size }) => sum + size, 0))],
            intoRow
        ]
    })
    setOverlayHandler(async () => {
        tellSettings(title, Lang.queryJS('settings.mapAdding'), { busy: true })
        try {
            await changeMods(() => DropinModUtil.addWorlds(path.join(ConfigManager.getInstanceDirectory(), id), worlds))
            drawContinue()
            tellSettings(title, Lang.queryJS('settings.mapAdded'), { tone: 'success', items: [worldRow, intoRow] })
        } catch(err) {
            console.error('Could not add the map', err)
            const full = err.space || err.code === 'ENOSPC'
            tellSettings(title, Lang.queryJS(full ? 'settings.mapNoSpace' : 'settings.mapFailed'), { tone: 'error', detail: full ? '' : err.message.split(',')[0] })
        }
    })
    setDismissHandler(null)
    toggleOverlay(true, true)
}

document.getElementById('settingsMapButton').onclick = async () => {
    const { filePaths } = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), {
        // Safari unpacks downloads by itself. Only a Mac lets the player pick either kind.
        properties: ['openFile', ...(process.platform === 'darwin' ? ['openDirectory'] : [])],
        defaultPath: remote.app.getPath('downloads'),
        filters: [{ name: 'Zip', extensions: ['zip'] }]
    })
    if(filePaths.length) await offerMaps(filePaths)
}

const mapDropHint = document.getElementById('mapDropHint')
let mapDropTimer

/** Whether files over the window could be a map. The drop areas of the settings take theirs first. */
const takesMaps = e => !e.defaultPrevented && e.dataTransfer.types.includes('Files') && !isOverlayVisible()
    && [VIEWS.landing, VIEWS.settings].includes(getCurrentView())

document.addEventListener('dragover', e => {
    const takes = takesMaps(e)
    mapDropHint.hidden = !takes
    // Not every way out of the window sends an event, but over it these keep coming.
    clearTimeout(mapDropTimer)
    mapDropTimer = setTimeout(() => mapDropHint.hidden = true, 600)
    if(!takes) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
})
document.addEventListener('drop', e => {
    mapDropHint.hidden = true
    if(!takesMaps(e)) return
    e.preventDefault()
    const sources = [...e.dataTransfer.files].map(file => require('electron').webUtils.getPathForFile(file)).filter(Boolean)
    if(sources.length) offerMaps(sources)
})

function setLanguageOptions(arr, selected){
    const cont = document.getElementById('settingsLanguageOptions')
    cont.innerHTML = ''
    for(let opt of arr) {
        const d = document.createElement('DIV')
        d.innerHTML = opt.fullName
        d.setAttribute('value', opt.code)
        if(opt.code === selected) {
            d.setAttribute('selected', '')
            document.getElementById('settingsLanguageSelected').innerHTML = opt.fullName
        }
        d.addEventListener('click', function(e) {
            this.parentNode.previousElementSibling.innerHTML = this.innerHTML
            for(let sib of this.parentNode.children){
                sib.removeAttribute('selected')
            }
            this.setAttribute('selected', '')
            closeSettingsSelect()
            saveLanguageSettings()
            ConfigManager.save()
        })
        cont.appendChild(d)
    }
}

function saveLanguageSettings(){
    let sel = 'hu_HU'
    for(let opt of document.getElementById('settingsLanguageOptions').childNodes){
        if(opt.hasAttribute('selected')){
            sel = opt.getAttribute('value')
        }
    }

    if (ConfigManager.getLanguage() !== sel) {
        Lang.selectLanguage(sel)
        ConfigManager.setLanguage(sel)
        // These rows are written from code, so the page's language pass skips them.
        prepareBackupList().catch(err => console.warn('Could not list the backups', err))
    }
}

function saveStartupVersionSettings(){
    let sel = null
    for(let opt of document.getElementById('settingsStartupVersionOptions').childNodes){
        if(opt.hasAttribute('selected')){
            sel = opt.getAttribute('value')
        }
    }
    ConfigManager.setStartupVersion(sel)
    if(sel === 'noversion' || !sel){
        ConfigManager.setLaunchOnStartup(false)
    } else {
        ConfigManager.setLaunchOnStartup(true)
    }
}

async function setStartupVersionOptions(selected){
    const cont = document.getElementById('settingsStartupVersionOptions')
    const dist = await DistroAPI.getDistribution()
    cont.innerHTML = ''
    
    // Add "noversion" option
    const noVerDiv = document.createElement('DIV')
    noVerDiv.innerHTML = Lang.queryJS('settings.noVersionSelected')
    noVerDiv.setAttribute('value', 'noversion')
    if(selected === 'noversion' || !selected) {
        noVerDiv.setAttribute('selected', '')
        document.getElementById('settingsStartupVersionSelected').innerHTML = Lang.queryJS('settings.noVersionSelected')
    }
    noVerDiv.addEventListener('click', function(e) {
        this.parentNode.previousElementSibling.innerHTML = this.innerHTML
        for(let sib of this.parentNode.children){
            sib.removeAttribute('selected')
        }
        this.setAttribute('selected', '')
        closeSettingsSelect()
        saveStartupVersionSettings()
        ConfigManager.save()
    })
    cont.appendChild(noVerDiv)

    if(dist && dist.servers) {
        for(let server of dist.servers) {
            const d = document.createElement('DIV')
            d.innerHTML = server.rawServer.name
            d.setAttribute('value', server.rawServer.id)
            if(server.rawServer.id === selected) {
                d.setAttribute('selected', '')
                document.getElementById('settingsStartupVersionSelected').innerHTML = server.rawServer.name
            }
            d.addEventListener('click', function(e) {
                this.parentNode.previousElementSibling.innerHTML = this.innerHTML
                for(let sib of this.parentNode.children){
                    sib.removeAttribute('selected')
                }
                this.setAttribute('selected', '')
                closeSettingsSelect()
                saveStartupVersionSettings()
                ConfigManager.save()
            })
            cont.appendChild(d)
        }
    }
}

/** A game without a mod loader runs neither mods nor shaders, so their places are put away. */
function showForLoader(serv){
    const vanilla = serv.rawServer.loader === 'vanilla'
    document.getElementById('settingsModsContainer').hidden = vanilla
    document.getElementById('modVanillaNote').hidden = !vanilla
    document.getElementById('settingsShadersContainer').hidden = vanilla
    const shaders = document.querySelector('[data-pack-kind="shader"]')
    shaders.hidden = vanilla
    if(vanilla && shaders.getAttribute('aria-pressed') === 'true'){
        document.querySelector('[data-pack-kind="texture"]').click()
    }
}

// Server status bar functions.

/**
 * Load the currently selected server information onto the mods tab.
 */
async function loadSelectedServerOnModsTab(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())

    showForLoader(serv)

    for(const el of document.getElementsByClassName('settingsSelServContent')) {
        el.innerHTML = `
            <img class="serverListingImg" src="${serv.rawServer.icon}"/>
            <div class="serverListingDetails">
                <span class="serverListingName">${serv.rawServer.name}</span>
                <span class="serverListingDescription">${serv.rawServer.description}</span>
                <div class="serverListingInfo">
                    <div class="serverListingVersion">${serv.rawServer.minecraftVersion}</div>
                    <div class="serverListingRevision">${serv.rawServer.version}</div>
                    ${serv.rawServer.mainServer ? `<div class="serverListingStarWrapper">
                        <svg id="Layer_1" viewBox="0 0 107.45 104.74" width="20px" height="20px">
                            <defs>
                                <style>.cls-1{fill:#fff;}.cls-2{fill:none;stroke:#fff;stroke-miterlimit:10;}</style>
                            </defs>
                            <path class="cls-1" d="M100.93,65.54C89,62,68.18,55.65,63.54,52.13c2.7-5.23,18.8-19.2,28-27.55C81.36,31.74,63.74,43.87,58.09,45.3c-2.41-5.37-3.61-26.52-4.37-39-.77,12.46-2,33.64-4.36,39-5.7-1.46-23.3-13.57-33.49-20.72,9.26,8.37,25.39,22.36,28,27.55C39.21,55.68,18.47,62,6.52,65.55c12.32-2,33.63-6.06,39.34-4.9-.16,5.87-8.41,26.16-13.11,37.69,6.1-10.89,16.52-30.16,21-33.9,4.5,3.79,14.93,23.09,21,34C70,86.84,61.73,66.48,61.59,60.65,67.36,59.49,88.64,63.52,100.93,65.54Z"/>
                            <circle class="cls-2" cx="53.73" cy="53.9" r="38"/>
                        </svg>
                        <span class="serverListingStarTooltip">${Lang.queryJS('settings.latestVersion')}</span>
                    </div>` : ''}
                </div>
            </div>
        `
        showVersionIcon(el.querySelector('.serverListingImg'), serv)
    }
}

// Bind functionality to the server switch button.
Array.from(document.getElementsByClassName('settingsSwitchServerButton')).forEach(el => {
    el.addEventListener('click', async e => {
        e.target.blur()
        await toggleServerSelection(true)
    })
})

/**
 * Function to refresh the current tab whenever the selected
 * server is changed.
 */
function animateSettingsTabRefresh(){
    $(`#${selectedSettingsTab}`).fadeOut(500, async () => {
        // The Mods and Packs tabs ask Modrinth when they are seen to come back. A frame has to
        // be drawn while they are hidden, or that is missed when preparing takes no time.
        await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)))
        await prepareSettings()
        $(`#${selectedSettingsTab}`).fadeIn(500)
    })
}

/**
 * Prepare the Mods tab for display.
 */
async function prepareModsTab(first){
    await refreshModsTab()
    await refreshPacksTab()
    await loadSelectedServerOnModsTab()
}

/**
 * Java Tab
 */

// DOM Cache
const settingsMaxRAMRange     = document.getElementById('settingsMaxRAMRange')
const settingsMinRAMRange     = document.getElementById('settingsMinRAMRange')
const settingsMaxRAMLabel     = document.getElementById('settingsMaxRAMLabel')
const settingsMinRAMLabel     = document.getElementById('settingsMinRAMLabel')
const settingsMemoryTotal     = document.getElementById('settingsMemoryTotal')
const settingsMemoryAvail     = document.getElementById('settingsMemoryAvail')
const settingsJavaExecDetails = document.getElementById('settingsJavaExecDetails')
const settingsJavaReqDesc     = document.getElementById('settingsJavaReqDesc')
const settingsJvmOptsLink     = document.getElementById('settingsJvmOptsLink')

// Bind on change event for min memory container.
settingsMinRAMRange.onchange = (e) => {

    // Current range values
    const sMaxV = Number(settingsMaxRAMRange.getAttribute('value'))
    const sMinV = Number(settingsMinRAMRange.getAttribute('value'))

    // Get reference to range bar.
    const bar = e.target.getElementsByClassName('rangeSliderBar')[0]
    // Calculate effective total memory.
    const max = os.totalmem()/1073741824

    // Change range bar color based on the selected value.
    if(sMinV >= max/2){
        bar.style.background = '#e86060'
    } else if(sMinV >= max/4) {
        bar.style.background = '#e8e18b'
    } else {
        bar.style.background = null
    }

    // Increase maximum memory if the minimum exceeds its value.
    if(sMaxV < sMinV){
        const sliderMeta = calculateRangeSliderMeta(settingsMaxRAMRange)
        updateRangedSlider(settingsMaxRAMRange, sMinV,
            ((sMinV-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc)
        settingsMaxRAMLabel.innerHTML = sMinV.toFixed(1) + 'G'
    }

    // Update label
    settingsMinRAMLabel.innerHTML = sMinV.toFixed(1) + 'G'
}

// Bind on change event for max memory container.
settingsMaxRAMRange.onchange = (e) => {
    // Current range values
    const sMaxV = Number(settingsMaxRAMRange.getAttribute('value'))
    const sMinV = Number(settingsMinRAMRange.getAttribute('value'))

    // Get reference to range bar.
    const bar = e.target.getElementsByClassName('rangeSliderBar')[0]
    // Calculate effective total memory.
    const max = os.totalmem()/1073741824

    // Change range bar color based on the selected value.
    if(sMaxV >= max/2){
        bar.style.background = '#e86060'
    } else if(sMaxV >= max/4) {
        bar.style.background = '#e8e18b'
    } else {
        bar.style.background = null
    }

    // Decrease the minimum memory if the maximum value is less.
    if(sMaxV < sMinV){
        const sliderMeta = calculateRangeSliderMeta(settingsMaxRAMRange)
        updateRangedSlider(settingsMinRAMRange, sMaxV,
            ((sMaxV-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc)
        settingsMinRAMLabel.innerHTML = sMaxV.toFixed(1) + 'G'
    }
    settingsMaxRAMLabel.innerHTML = sMaxV.toFixed(1) + 'G'
}

/**
 * Calculate common values for a ranged slider.
 * 
 * @param {Element} v The range slider to calculate against. 
 * @returns {Object} An object with meta values for the provided ranged slider.
 */
function calculateRangeSliderMeta(v){
    const val = {
        max: Number(v.getAttribute('max')),
        min: Number(v.getAttribute('min')),
        step: Number(v.getAttribute('step')),
    }
    val.ticks = (val.max-val.min)/val.step
    val.inc = 100/val.ticks
    return val
}

/**
 * Binds functionality to the ranged sliders. They're more than
 * just divs now :').
 */
function bindRangeSlider(){
    Array.from(document.getElementsByClassName('rangeSlider')).map((v) => {

        // Reference the track (thumb).
        const track = v.getElementsByClassName('rangeSliderTrack')[0]

        // Set the initial slider value.
        const value = v.getAttribute('value')
        const sliderMeta = calculateRangeSliderMeta(v)

        updateRangedSlider(v, value, ((value-sliderMeta.min)/sliderMeta.step)*sliderMeta.inc)

        // The magic happens when we click on the track.
        track.onmousedown = (e) => {

            // Stop moving the track on mouse up.
            document.onmouseup = (e) => {
                document.onmousemove = null
                document.onmouseup = null
            }

            // Move slider according to the mouse position.
            document.onmousemove = (e) => {

                // Distance from the beginning of the bar in pixels.
                const diff = e.pageX - v.offsetLeft - track.offsetWidth/2
                
                // Don't move the track off the bar.
                if(diff >= 0 && diff <= v.offsetWidth-track.offsetWidth/2){

                    // Convert the difference to a percentage.
                    const perc = (diff/v.offsetWidth)*100
                    // Calculate the percentage of the closest notch.
                    const notch = Number(perc/sliderMeta.inc).toFixed(0)*sliderMeta.inc

                    // If we're close to that notch, stick to it.
                    if(Math.abs(perc-notch) < sliderMeta.inc/2){
                        updateRangedSlider(v, sliderMeta.min+(sliderMeta.step*(notch/sliderMeta.inc)), notch)
                    }
                }
            }
        }
    }) 
}

/**
 * Update a ranged slider's value and position.
 * 
 * @param {Element} element The ranged slider to update.
 * @param {string | number} value The new value for the ranged slider.
 * @param {number} notch The notch that the slider should now be at.
 */
function updateRangedSlider(element, value, notch){
    const oldVal = element.getAttribute('value')
    const bar = element.getElementsByClassName('rangeSliderBar')[0]
    const track = element.getElementsByClassName('rangeSliderTrack')[0]
    
    element.setAttribute('value', value)

    if(notch < 0){
        notch = 0
    } else if(notch > 100) {
        notch = 100
    }

    const event = new MouseEvent('change', {
        target: element,
        type: 'change',
        bubbles: false,
        cancelable: true
    })

    let cancelled = !element.dispatchEvent(event)

    if(!cancelled){
        track.style.left = notch + '%'
        bar.style.width = notch + '%'
    } else {
        element.setAttribute('value', oldVal)
    }
}

/**
 * Display the total and available RAM.
 */
function populateMemoryStatus(){
    settingsMemoryTotal.innerHTML = Number((os.totalmem()-1073741824)/1073741824).toFixed(1) + 'G'
    // macOS counts its file cache as used, though it gives it up when asked.
    let available = os.freemem()
    if(process.platform === 'darwin'){
        const { free, fileBacked, purgeable } = process.getSystemMemoryInfo()
        available = (free + fileBacked + purgeable) * 1024
    }
    settingsMemoryAvail.innerHTML = Number(available/1073741824).toFixed(1) + 'G'
}

/**
 * Validate the provided executable path and display the data on
 * the UI.
 * 
 * @param {string} execPath The executable path to populate against.
 */
async function populateJavaExecDetails(execPath){
    // Nothing is chosen before the first start, which is not an error.
    if(!execPath){
        settingsJavaExecDetails.textContent = Lang.queryJS('settings.javaAutomatic')
        return
    }
    const server = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())

    const details = await JavaRuntime.validate(ensureJavaDirIsRoot(execPath), server.effectiveJavaOptions)

    if(details != null) {
        settingsJavaExecDetails.innerHTML = `${Lang.queryJS('settings.javaSelected')} ${details.semverStr} (${details.vendor})`
    } else {
        settingsJavaExecDetails.innerHTML = Lang.queryJS('settings.javaNotFound')
    }
}

function populateJavaReqDesc(server) {
    settingsJavaReqDesc.innerHTML = `${Lang.queryJS('settings.javaRequired')} ${server.effectiveJavaOptions.suggestedMajor} x64.`
}

function populateJvmOptsLink(server) {
    const major = server.effectiveJavaOptions.suggestedMajor
    settingsJvmOptsLink.innerHTML = `${Lang.queryJS('settings.javaAvailable')} ${major} (HotSpot VM)`
    if(major >= 12) {
        settingsJvmOptsLink.href = `https://docs.oracle.com/en/java/javase/${major}/docs/specs/man/java.html#extra-options-for-java`
    }
    else if(major >= 11) {
        settingsJvmOptsLink.href = 'https://docs.oracle.com/en/java/javase/11/tools/java.html#GUID-3B1CE181-CD30-4178-9602-230B800D4FAE'
    }
    else if(major >= 9) {
        settingsJvmOptsLink.href = `https://docs.oracle.com/javase/${major}/tools/java.htm`
    }
    else {
        settingsJvmOptsLink.href = `https://docs.oracle.com/javase/${major}/docs/technotes/tools/${process.platform === 'win32' ? 'windows' : 'unix'}/java.html`
    }
}

function bindMinMaxRam(server) {
    // Store maximum memory values.
    const SETTINGS_MAX_MEMORY = ConfigManager.getAbsoluteMaxRAM(server.rawServer.javaOptions?.ram)
    const SETTINGS_MIN_MEMORY = ConfigManager.getAbsoluteMinRAM(server.rawServer.javaOptions?.ram)

    // Set the max and min values for the ranged sliders.
    settingsMaxRAMRange.setAttribute('max', SETTINGS_MAX_MEMORY)
    settingsMaxRAMRange.setAttribute('min', SETTINGS_MIN_MEMORY)
    settingsMinRAMRange.setAttribute('max', SETTINGS_MAX_MEMORY)
    settingsMinRAMRange.setAttribute('min', SETTINGS_MIN_MEMORY)
}

/**
 * Prepare the Java tab for display.
 */
async function prepareJavaTab(){
    const server = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    if(!server) return
    bindMinMaxRam(server)
    bindRangeSlider(server)
    populateMemoryStatus()
    populateJavaReqDesc(server)
    populateJvmOptsLink(server)
}

/**
 * About Tab
 */

const settingsTabAbout             = document.getElementById('settingsTabAbout')
const settingsAboutChangelogTitle  = settingsTabAbout.getElementsByClassName('settingsChangelogTitle')[0]
const settingsAboutChangelogText   = settingsTabAbout.getElementsByClassName('settingsChangelogText')[0]
const settingsAboutChangelogButton = settingsTabAbout.getElementsByClassName('settingsChangelogButton')[0]

// Bind the devtools toggle button.
document.getElementById('settingsAboutDevToolsButton').onclick = (e) => {
    let window = remote.getCurrentWindow()
    window.toggleDevTools()
}

/**
 * Return whether or not the provided version is a prerelease.
 * 
 * @param {string} version The semver version to test.
 * @returns {boolean} True if the version is a prerelease, otherwise false.
 */
function isPrerelease(version){
    const preRelComp = semver.prerelease(version)
    return preRelComp != null && preRelComp.length > 0
}

/**
 * Utility method to display version information on the
 * About and Update settings tabs.
 * 
 * @param {string} version The semver version to display.
 * @param {Element} valueElement The value element.
 * @param {Element} titleElement The title element.
 * @param {Element} checkElement The check mark element.
 */
function populateVersionInformation(version, valueElement, titleElement, checkElement){
    valueElement.innerHTML = version
    if(isPrerelease(version)){
        titleElement.innerHTML = Lang.queryJS('settings.betaRelease')
        titleElement.style.color = '#ff886d'
        checkElement.style.background = '#ff886d'
    } else {
        titleElement.innerHTML = Lang.queryJS('settings.stableRelease')
        titleElement.style.color = null
        checkElement.style.background = null
    }
}

/**
 * Retrieve the version information and display it on the UI.
 */
function populateAboutVersionInformation(){
    populateVersionInformation(remote.app.getVersion(), document.getElementById('settingsAboutCurrentVersionValue'), document.getElementById('settingsAboutCurrentVersionTitle'), document.getElementById('settingsAboutCurrentVersionCheck'))
}

/**
 * Fetches the GitHub atom release feed and parses it for the release notes
 * of the current version. This value is displayed on the UI.
 */
function populateReleaseNotes(){
    const versionReleaseNotes = document.getElementById('versionReleaseNotes')
    $.ajax({
        url: 'https://github.com/PlayClan/PCLauncher/releases.atom',
        success: (data) => {
            const version = 'v' + remote.app.getVersion()
            const entries = $(data).find('entry')
            
            for(let i=0; i<entries.length; i++){
                const entry = $(entries[i])
                let id = entry.find('id').text()
                id = id.substring(id.lastIndexOf('/')+1)

                if(id === version){
                    settingsAboutChangelogTitle.replaceChildren(...outsideHTML(entry.find('title').text()))
                    const content = entry.find('content').text();
                    
                    // Function to remove h2 tags and their content
                    const removeH2Tags = (text) => {
                        return text.replace(/<h2>.*?<\/h2>/gi, '');
                    };
                    
                    // Check if content has an HR tag which divides languages
                    if (content.includes('<hr>') || content.includes('<hr/>') || content.includes('<hr />')) {
                        const parts = content.split(/<hr\s*\/?>/i);
                        if (parts.length >= 2) {
                            // First part is English, second part is Hungarian
                            const englishContent = removeH2Tags(parts[0]);
                            const hungarianContent = removeH2Tags(parts[1]);
                            
                            // Display based on selected language
                            const currentLang = ConfigManager.getLanguage();
                            settingsAboutChangelogText.replaceChildren(...outsideHTML(currentLang === 'hu_HU' ? hungarianContent : englishContent));
                            versionReleaseNotes.replaceChildren(...outsideHTML(currentLang === 'hu_HU' ? hungarianContent : englishContent));
                        } else {
                            settingsAboutChangelogText.replaceChildren(...outsideHTML(removeH2Tags(content)));
                            versionReleaseNotes.replaceChildren(...outsideHTML(removeH2Tags(content)));
                        }
                    } else {
                        settingsAboutChangelogText.replaceChildren(...outsideHTML(removeH2Tags(content)));
                        versionReleaseNotes.replaceChildren(...outsideHTML(removeH2Tags(content)));
                    }
                    settingsAboutChangelogButton.href = entry.find('link').attr('href')
                }
            }
            // No release has this version's tag. Say so rather than leave the what's new panel loading.
            if(!versionReleaseNotes.innerHTML) versionReleaseNotes.innerHTML = Lang.queryJS('settings.changelogError')

        },
        timeout: 2500
    }).catch(err => {
        settingsAboutChangelogText.innerHTML = Lang.queryJS('settings.changelogError')
        versionReleaseNotes.innerHTML = Lang.queryJS('settings.changelogError')
    })
}

/**
 * Prepare account tab for display.
 */
function prepareAboutTab(){
    populateAboutVersionInformation()
    populateReleaseNotes()
}

/**
 * Update Tab
 */

const settingsTabUpdate            = document.getElementById('settingsTabUpdate')
const settingsUpdateTitle          = document.getElementById('settingsUpdateTitle')
const settingsUpdateVersionCheck   = document.getElementById('settingsUpdateVersionCheck')
const settingsUpdateVersionTitle   = document.getElementById('settingsUpdateVersionTitle')
const settingsUpdateVersionValue   = document.getElementById('settingsUpdateVersionValue')
const settingsUpdateChangelogTitle = settingsTabUpdate.getElementsByClassName('settingsChangelogTitle')[0]
const settingsUpdateChangelogText  = settingsTabUpdate.getElementsByClassName('settingsChangelogText')[0]
const settingsUpdateChangelogCont  = settingsTabUpdate.getElementsByClassName('settingsChangelogContainer')[0]
const settingsUpdateActionButton   = document.getElementById('settingsUpdateActionButton')

/**
 * Update the properties of the update action button.
 * 
 * @param {string} text The new button text.
 * @param {boolean} disabled Optional. Disable or enable the button
 * @param {function} handler Optional. New button event handler.
 */
function settingsUpdateButtonStatus(text, disabled = false, handler = null){
    settingsUpdateActionButton.innerHTML = text
    settingsUpdateActionButton.disabled = disabled
    // Disabled means a check or download is running.
    settingsUpdateActionButton.parentElement.toggleAttribute('busy', disabled)
    if(handler != null){
        settingsUpdateActionButton.onclick = handler
    }
}

/**
 * Populate the update tab with relevant information.
 * 
 * @param {Object} data The update data.
 */
function populateSettingsUpdateInformation(data){
    if(data != null){
        settingsUpdateTitle.innerHTML = `${Lang.queryJS('settings.new')} ${isPrerelease(data.version) ? Lang.queryJS('settings.beta') : Lang.queryJS('settings.stable')} ${Lang.queryJS('settings.updateAvailable')}!`
        settingsUpdateChangelogCont.style.display = null
        settingsUpdateChangelogTitle.replaceChildren(...outsideHTML(data.releaseName))
        settingsUpdateChangelogText.replaceChildren(...outsideHTML(data.releaseNotes))
        populateVersionInformation(data.version, settingsUpdateVersionValue, settingsUpdateVersionTitle, settingsUpdateVersionCheck)
        
        settingsUpdateButtonStatus(Lang.queryJS('settings.download'), true)
    } else {
        settingsUpdateTitle.innerHTML = Lang.queryJS('settings.noUpdate')
        settingsUpdateChangelogCont.style.display = 'none'
        populateVersionInformation(remote.app.getVersion(), settingsUpdateVersionValue, settingsUpdateVersionTitle, settingsUpdateVersionCheck)
        settingsUpdateButtonStatus(Lang.queryJS('settings.searchForUpdate'), false, () => {
            if(!isDev){
                ipcRenderer.send('autoUpdateAction', 'checkForUpdate')
                settingsUpdateButtonStatus(Lang.queryJS('settings.searchForUpdate') + '...', true)
            }
        })
    }
}

/**
 * Prepare update tab for display.
 * 
 * @param {Object} data The update data.
 */
function prepareUpdateTab(data = null){
    populateSettingsUpdateInformation(data)
}

function bindInstantSave(){
    for(const v of document.getElementById('settingsContainer').querySelectorAll('[cValue]')){
        // Added beside the control's own handler. Assigning onchange here once replaced the memory sliders'.
        v.addEventListener('change', () => {
            saveSettingsValues()
            ConfigManager.save()
        })
    }
}

/**
 * Settings preparation functions.
 */

/**
  * Prepare the entire settings UI.
  * 
  * @param {boolean} first Whether or not it is the first load.
  */
async function prepareSettings(first = false) {
    settlePlayTime()
    preparePlayTime()
    // Needs no selected version, as it makes a new one.
    document.getElementById('settingsImportAppContainer').hidden = !ModrinthApp.findDir()
    if(first){
        setupSettingsTabs()
        initSettingsValidators()
        prepareUpdateTab()
        bindInstantSave()
    } else if(ConfigManager.getSelectedServer()){
        await prepareModsTab()
        await prepareCopySettings()
        prepareOwnLaunch()
        prepareGallery().catch(err => console.warn('Could not list the screenshots', err))
        // Not awaited, measuring large backups must not hold the settings back.
        prepareBackupList().catch(err => console.warn('Could not list the backups', err))
        await prepareImport()
    }
    await initSettingsValues()
    prepareAccountsTab()
    await prepareJavaTab()
    prepareAboutTab()
}

// Prepare the settings UI on startup.
//prepareSettings(true)

// Open the selected version's game folder, or a folder inside it.
// Delegated, because the main screen has these buttons too and loads after this script.
document.addEventListener('click', e => {
    const button = e.target.closest('[data-folder]')
    if(button && ConfigManager.getSelectedServer()){
        const folder = path.join(ConfigManager.getInstanceDirectory(), ConfigManager.getSelectedServer(), button.dataset.folder)
        DropinModUtil.validateDir(folder)
        shell.openPath(folder)
    }
})
