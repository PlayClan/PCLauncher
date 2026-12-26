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
                properties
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
                    } else {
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
    saveModConfiguration()
    saveLanguageSettings()
    saveStartupVersionSettings()
    ConfigManager.save()
    saveDropinModConfiguration()
    saveShaderpackSettings()
}

/* Closes the settings view and saves all data. */
settingsNavDone.onclick = () => {
    fullSettingsSave()
    switchView(getCurrentView(), VIEWS.landing)
}

/**
 * Account Management Tab
 */

const msftLoginLogger = LoggerUtil.getLogger('Microsoft Login')
const pcLoginLogger = LoggerUtil.getLogger('PlayClan Login')
const msftLogoutLogger = LoggerUtil.getLogger('Microsoft Logout')

// Bind the add microsoft account button.
document.getElementById('settingsAddMicrosoftAccount').onclick = (e) => {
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
        val.onclick = (e) => {
            if(val.hasAttribute('selected')){
                return
            }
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
        val.onclick = (e) => {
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
                    <img class="settingsAuthAccountImage" alt="${acc.displayName}" src="https://mc-heads.net/body/${acc.uuid}/60">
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
            .then(details => showAccountDetails(card, details))
    }
}

/**
 * Prepare the accounts tab for display.
 */
function prepareAccountsTab() {
    populateAuthAccounts()
    bindAuthAccountSelect()
    bindAuthAccountLogOut()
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
 * Mods Tab
 */

const settingsModsContainer = document.getElementById('settingsModsContainer')

/**
 * Resolve and update the mods on the UI.
 */
async function resolveModsForUI(){
    const serv = ConfigManager.getSelectedServer()

    const distro = await DistroAPI.getDistribution()
    const servConf = ConfigManager.getModConfiguration(serv)

    const modStr = parseModulesForUI(distro.getServerById(serv).modules, false, servConf.mods)

    document.getElementById('settingsReqModsContent').innerHTML = modStr.reqMods
    document.getElementById('settingsOptModsContent').innerHTML = modStr.optMods
}

/**
 * Recursively build the mod UI elements.
 * 
 * @param {Object[]} mdls An array of modules to parse.
 * @param {boolean} submodules Whether or not we are parsing submodules.
 * @param {Object} servConf The server configuration object for this module level.
 */
function parseModulesForUI(mdls, submodules, servConf){

    let reqMods = ''
    let optMods = ''

    for(const mdl of mdls){

        if(mdl.rawModule.type === Type.ForgeMod || mdl.rawModule.type === Type.LiteMod || mdl.rawModule.type === Type.LiteLoader || mdl.rawModule.type === Type.FabricMod){

            if(mdl.getRequired().value){

                reqMods += `<div id="${mdl.getVersionlessMavenIdentifier()}" class="settingsBaseMod settings${submodules ? 'Sub' : ''}Mod" enabled>
                    <div class="settingsModContent">
                        <div class="settingsModMainWrapper">
                            <div class="settingsModStatus"></div>
                            <div class="settingsModDetails">
                                <span class="settingsModName">${mdl.rawModule.name}</span>
                                <span class="settingsModVersion">v${mdl.mavenComponents.version}</span>
                            </div>
                        </div>
                        <label class="toggleSwitch" reqmod>
                            <input type="checkbox" checked disabled>
                            <span class="toggleSwitchSlider"></span>
                        </label>
                    </div>
                    ${mdl.subModules.length > 0 ? `<div class="settingsSubModContainer">
                        ${Object.values(parseModulesForUI(mdl.subModules, true, servConf[mdl.getVersionlessMavenIdentifier()])).join('')}
                    </div>` : ''}
                </div>`

            } else {

                const conf = servConf[mdl.getVersionlessMavenIdentifier()]
                const val = typeof conf === 'object' ? conf.value : conf

                optMods += `<div id="${mdl.getVersionlessMavenIdentifier()}" class="settingsBaseMod settings${submodules ? 'Sub' : ''}Mod" ${val ? 'enabled' : ''}>
                    <div class="settingsModContent">
                        <div class="settingsModMainWrapper">
                            <div class="settingsModStatus"></div>
                            <div class="settingsModDetails">
                                <span class="settingsModName">${mdl.rawModule.name}</span>
                                <span class="settingsModVersion">v${mdl.mavenComponents.version}</span>
                            </div>
                        </div>
                        <label class="toggleSwitch">
                            <input type="checkbox" formod="${mdl.getVersionlessMavenIdentifier()}" ${val ? 'checked' : ''}>
                            <span class="toggleSwitchSlider"></span>
                        </label>
                    </div>
                    ${mdl.subModules.length > 0 ? `<div class="settingsSubModContainer">
                        ${Object.values(parseModulesForUI(mdl.subModules, true, conf.mods)).join('')}
                    </div>` : ''}
                </div>`

            }
        }
    }

    return {
        reqMods,
        optMods
    }

}

/**
 * Bind functionality to mod config toggle switches. Switching the value
 * will also switch the status color on the left of the mod UI.
 */
function bindModsToggleSwitch(){
    const sEls = settingsModsContainer.querySelectorAll('[formod]')
    Array.from(sEls).map((v, index, arr) => {
        v.onchange = () => {
            if(v.checked) {
                document.getElementById(v.getAttribute('formod')).setAttribute('enabled', '')
            } else {
                document.getElementById(v.getAttribute('formod')).removeAttribute('enabled')
            }
            saveModConfiguration()
            saveDropinModConfiguration() // Handles dropin mods if any
            ConfigManager.save()
        }
    })
}


/**
 * Save the mod configuration based on the UI values.
 */
function saveModConfiguration(){
    const serv = ConfigManager.getSelectedServer()
    const modConf = ConfigManager.getModConfiguration(serv)
    modConf.mods = _saveModConfiguration(modConf.mods)
    ConfigManager.setModConfiguration(serv, modConf)
}

/**
 * Recursively save mod config with submods.
 * 
 * @param {Object} modConf Mod config object to save.
 */
function _saveModConfiguration(modConf){
    for(let m of Object.entries(modConf)){
        const tSwitch = settingsModsContainer.querySelectorAll(`[formod='${m[0]}']`)
        if(tSwitch.length > 0){
            if(!tSwitch[0].hasAttribute('dropin')){
                if(typeof m[1] === 'boolean'){
                    modConf[m[0]] = tSwitch[0].checked
                } else {
                    if(m[1] != null){
                        modConf[m[0]].value = tSwitch[0].checked
                        modConf[m[0]].mods = _saveModConfiguration(modConf[m[0]].mods)
                    }
                }
            }
        } else {
            if(typeof m[1] !== 'boolean' && m[1] != null){
                modConf[m[0]].mods = _saveModConfiguration(modConf[m[0]].mods)
            }
        }
    }
    return modConf
}

// Drop-in mod elements.

let CACHE_SETTINGS_MODS_DIR
let CACHE_DROPIN_MODS

/**
 * Resolve any located drop-in mods for this server and
 * populate the results onto the UI.
 */
async function resolveDropinModsForUI(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    CACHE_SETTINGS_MODS_DIR = path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id, 'mods')
    CACHE_DROPIN_MODS = DropinModUtil.scanForDropinMods(CACHE_SETTINGS_MODS_DIR, serv.rawServer.minecraftVersion)

    let dropinMods = ''

    for(dropin of CACHE_DROPIN_MODS){
        dropinMods += `<div id="${dropin.fullName}" class="settingsBaseMod settingsDropinMod" ${!dropin.disabled ? 'enabled' : ''}>
                    <div class="settingsModContent">
                        <div class="settingsModMainWrapper">
                            <div class="settingsModStatus"></div>
                            <div class="settingsModDetails">
                                <span class="settingsModName">${dropin.name}</span>
                                <div class="settingsDropinRemoveWrapper">
                                    <button class="settingsDropinRemoveButton" remmod="${dropin.fullName}">${Lang.queryJS('settings.remove')}</button>
                                </div>
                            </div>
                        </div>
                        <label class="toggleSwitch">
                            <input type="checkbox" formod="${dropin.fullName}" dropin ${!dropin.disabled ? 'checked' : ''}>
                            <span class="toggleSwitchSlider"></span>
                        </label>
                    </div>
                </div>`
    }

    document.getElementById('settingsDropinModsContent').innerHTML = dropinMods
}

/**
 * Bind the remove button for each loaded drop-in mod.
 */
function bindDropinModsRemoveButton(){
    const sEls = settingsModsContainer.querySelectorAll('[remmod]')
    Array.from(sEls).map((v, index, arr) => {
        v.onclick = async () => {
            const fullName = v.getAttribute('remmod')
            const res = await DropinModUtil.deleteDropinMod(CACHE_SETTINGS_MODS_DIR, fullName)
            if(res){
                document.getElementById(fullName).remove()
            } else {
                setOverlayContent(
                    `${Lang.queryJS('settings.deleteModHeader')}${fullName}`,
                    Lang.queryJS('settings.deleteMod'),
                    Lang.queryJS('settings.ok')
                )
                setOverlayExtras({ tone: 'warning' })
                setOverlayHandler(null)
                toggleOverlay(true)
            }
        }
    })
}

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

/**
 * Bind functionality to the file system button for the selected
 * server configuration.
 */
function bindDropinModFileSystemButton(){
    bindFolderDropButton(document.getElementById('settingsDropinFileSystemButton'), () => CACHE_SETTINGS_MODS_DIR, async files => {
        DropinModUtil.addDropinMods(files, CACHE_SETTINGS_MODS_DIR)
        await reloadDropinMods()
    })
}

/**
 * Save drop-in mod states. Enabling and disabling is just a matter
 * of adding/removing the .disabled extension.
 */
function saveDropinModConfiguration(){
    for(dropin of CACHE_DROPIN_MODS){
        const dropinUI = document.getElementById(dropin.fullName)
        if(dropinUI != null){
            const dropinUIEnabled = dropinUI.hasAttribute('enabled')
            if(DropinModUtil.isDropinModEnabled(dropin.fullName) != dropinUIEnabled){
                DropinModUtil.toggleDropinMod(CACHE_SETTINGS_MODS_DIR, dropin.fullName, dropinUIEnabled).catch(err => {
                    if(!isOverlayVisible()){
                        setOverlayContent(
                            Lang.queryJS('settings.errorModHeader'),
                            err.message,
                            Lang.queryJS('settings.ok')
                        )
                        setOverlayExtras({ tone: 'error' })
                        setOverlayHandler(null)
                        toggleOverlay(true)
                    }
                })
            }
        }
    }
}

// F5 rereads the files of the mods tab or the packs tab, whichever is open.
document.addEventListener('keydown', async (e) => {
    if(getCurrentView() === VIEWS.settings && e.key === 'F5'){
        if(selectedSettingsTab === 'settingsTabMods'){
            await reloadDropinMods()
        } else if(selectedSettingsTab === 'settingsTabPacks'){
            saveShaderpackSettings()
            await resolveShaderpacksForUI()
            await resolveResourcepacksForUI()
        }
    }
    if(getCurrentView() === VIEWS.settings){
        if(e.key === 'Escape'){
            fullSettingsSave()
            switchView(getCurrentView(), VIEWS.landing)
        }
    }
})

async function reloadDropinMods(){
    await resolveDropinModsForUI()
    bindDropinModsRemoveButton()
    bindDropinModFileSystemButton()
    bindModsToggleSwitch()
}

// Shaderpack

let CACHE_SETTINGS_INSTANCE_DIR
let CACHE_SHADERPACKS
let CACHE_SELECTED_SHADERPACK
let CACHE_USING_FABRIC_LOADER

/**
 * Load shaderpack information.
 */
async function resolveShaderpacksForUI(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())
    CACHE_SETTINGS_INSTANCE_DIR = path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id)
    CACHE_SHADERPACKS = DropinModUtil.scanForShaderpacks(CACHE_SETTINGS_INSTANCE_DIR)
    CACHE_USING_FABRIC_LOADER = serv.modules.some(mdl => mdl.rawModule.type === Type.Fabric)
    CACHE_SELECTED_SHADERPACK = DropinModUtil.getEnabledShaderpack(CACHE_SETTINGS_INSTANCE_DIR, CACHE_USING_FABRIC_LOADER)

    setShadersOptions(CACHE_SHADERPACKS, CACHE_SELECTED_SHADERPACK)
}

function setShadersOptions(arr, selected){
    const cont = document.getElementById('settingsShadersOptions')
    cont.innerHTML = ''
    for(let opt of arr) {
        const d = document.createElement('DIV')
        d.innerHTML = opt.name
        d.setAttribute('value', opt.fullName)
        if(opt.fullName === selected) {
            d.setAttribute('selected', '')
            document.getElementById('settingsShadersSelected').innerHTML = opt.name
        }
        d.addEventListener('click', function(e) {
            this.parentNode.previousElementSibling.innerHTML = this.innerHTML
            for(let sib of this.parentNode.children){
                sib.removeAttribute('selected')
            }
            this.setAttribute('selected', '')
            closeSettingsSelect()
            saveShaderpackSettings()
        })
        cont.appendChild(d)
    }
}

function saveShaderpackSettings(){
    let sel = 'OFF'
    for(let opt of document.getElementById('settingsShadersOptions').childNodes){
        if(opt.hasAttribute('selected')){
            sel = opt.getAttribute('value')
        }
    }
    DropinModUtil.setEnabledShaderpack(CACHE_SETTINGS_INSTANCE_DIR, sel, CACHE_USING_FABRIC_LOADER)
}

function bindShaderpackButton() {
    bindFolderDropButton(document.getElementById('settingsShaderpackButton'), () => path.join(CACHE_SETTINGS_INSTANCE_DIR, 'shaderpacks'), async files => {
        DropinModUtil.addShaderpacks(files, CACHE_SETTINGS_INSTANCE_DIR)
        saveShaderpackSettings()
        await resolveShaderpacksForUI()
    })
}

// Resource packs. The game chooses which are active, so the launcher only adds and lists them.

let resourcepackScan = 0

// Pack makers colour file names with Minecraft's section sign codes.
const resourcepackTitle = fileName => fileName.replace(/\.zip$/, '').replace(/\u00a7./g, '').trim()

async function resolveResourcepacksForUI(){
    const scan = ++resourcepackScan
    const dir = CACHE_SETTINGS_INSTANCE_DIR
    const rows = []
    const names = DropinModUtil.scanForResourcepacks(dir).sort((a, b) => resourcepackTitle(a).localeCompare(resourcepackTitle(b)))
    for(const name of names){
        rows.push(resourcepackRow(name, await DropinModUtil.readResourcepack(dir, name)))
    }
    // A newer scan may have started while this one was reading. Only the newest one draws.
    if(scan !== resourcepackScan) return
    if(rows.length === 0){
        rows.push(Object.assign(document.createElement('p'), { className: 'settingsResourcepackEmpty', textContent: Lang.queryJS('settings.resourcepacksEmpty') }))
    }
    document.getElementById('settingsResourcepackContent').replaceChildren(...rows)
}

function resourcepackRow(fileName, { icon, description }){
    const make = (tag, className, textContent = '') => Object.assign(document.createElement(tag), { className, textContent })
    const title = resourcepackTitle(fileName)
    const image = make(icon ? 'img' : 'div', 'settingsResourcepackIcon', icon ? '' : title.charAt(0).toUpperCase())
    if(icon){
        image.src = icon
        image.alt = ''
    }
    const details = make('div', 'settingsResourcepackDetails')
    details.append(make('span', 'settingsResourcepackName', title), make('span', 'settingsResourcepackDescription', description))
    const row = make('div', 'settingsResourcepack')
    row.append(image, details)
    return row
}

function bindResourcepackButton() {
    bindFolderDropButton(document.getElementById('settingsResourcepackButton'), () => path.join(CACHE_SETTINGS_INSTANCE_DIR, 'resourcepacks'), files => {
        DropinModUtil.addResourcepacks(files, CACHE_SETTINGS_INSTANCE_DIR)
        return resolveResourcepacksForUI()
    })
}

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
    // Minecraft writes its options when it closes, over whatever was copied.
    if(isGameRunning){
        setOverlayContent(title, Lang.queryJS('settings.copyGameRunning'), Lang.queryJS('settings.ok'))
        setOverlayExtras({ tone: 'warning' })
        setOverlayHandler(null)
        toggleOverlay(true)
        return
    }
    setOverlayContent(title, Lang.queryJS('settings.copyConfirm'), Lang.queryJS('settings.copyButton'), Lang.queryJS('landing.cancel'))
    setOverlayExtras({
        items: [[Lang.queryJS('settings.copyFrom'), names.source], [Lang.queryJS('settings.copyTo'), names.target]],
        option: Lang.queryJS('settings.copyPacks')
    })
    setOverlayHandler(async () => {
        const packs = isOverlayOptionTicked()
        setOverlayContent(title, Lang.queryJS('settings.copying'), Lang.queryJS('settings.ok'))
        setOverlayExtras({ busy: true })
        toggleOverlay(true)
        let message, extras
        try {
            const version = serv => ({
                dir: path.join(ConfigManager.getInstanceDirectory(), serv.rawServer.id),
                fabric: serv.modules.some(mdl => mdl.rawModule.type === Type.Fabric)
            })
            const shipped = new Set(source.modules.map(mdl => mdl.rawModule.artifact?.path))
            const count = await DropinModUtil.copyGameSettings({ ...version(source), shipped }, version(target), packs)
            message = Lang.queryJS(packs ? 'settings.copyDonePacks' : 'settings.copyDone', { ...names, count })
            extras = { tone: 'success' }
        } catch(err) {
            console.error('Could not copy game settings', err)
            message = Lang.queryJS('settings.copyFailed')
            extras = { tone: 'error', detail: err.message.split(',')[0] }
        }
        // Reload the packs tab, or Done would write its old shader choice over the copied one.
        await resolveShaderpacksForUI()
        await resolveResourcepacksForUI()
        setOverlayContent(title, message, Lang.queryJS('settings.ok'))
        setOverlayExtras(extras)
        setOverlayHandler(null)
    })
    setDismissHandler(null)
    toggleOverlay(true, true)
}

// World backup.

document.getElementById('settingsBackupButton').onclick = async () => {
    const title = Lang.queryJS('settings.backupTitle')
    const show = (message, extras) => {
        setOverlayContent(title, message, Lang.queryJS('settings.ok'))
        setOverlayHandler(null)
        setOverlayExtras(extras)
        toggleOverlay(true)
    }
    // An open world would be copied half-written.
    if(isGameRunning) return show(Lang.queryJS('settings.backupGameRunning'), { tone: 'warning' })

    const instanceDir = path.join(ConfigManager.getInstanceDirectory(), ConfigManager.getSelectedServer())
    try {
        const count = await DropinModUtil.countWorlds(instanceDir)
        if(count === 0) return show(Lang.queryJS('settings.backupNone'))

        show(Lang.queryJS('settings.backupWorking'), { busy: true })
        const folder = await DropinModUtil.backupWorlds(instanceDir)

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
        show(Lang.queryJS('settings.backupFailed'), { tone: 'error', detail: err.message.split(',')[0] })
    }
}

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

// Server status bar functions.

/**
 * Load the currently selected server information onto the mods tab.
 */
async function loadSelectedServerOnModsTab(){
    const serv = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())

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
 * Save mod configuration for the current selected server.
 */
function saveAllModConfigurations(){
    saveModConfiguration()
    ConfigManager.save()
    saveDropinModConfiguration()
}

/**
 * Function to refresh the current tab whenever the selected
 * server is changed.
 */
function animateSettingsTabRefresh(){
    $(`#${selectedSettingsTab}`).fadeOut(500, async () => {
        await prepareSettings()
        $(`#${selectedSettingsTab}`).fadeIn(500)
    })
}

/**
 * Prepare the Mods tab for display.
 */
async function prepareModsTab(first){
    await resolveModsForUI()
    await resolveDropinModsForUI()
    await resolveShaderpacksForUI()
    await resolveResourcepacksForUI()
    bindDropinModsRemoveButton()
    bindDropinModFileSystemButton()
    bindShaderpackButton()
    bindResourcepackButton()
    bindModsToggleSwitch()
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
    settingsMemoryAvail.innerHTML = Number(os.freemem()/1073741824).toFixed(1) + 'G'
}

/**
 * Validate the provided executable path and display the data on
 * the UI.
 * 
 * @param {string} execPath The executable path to populate against.
 */
async function populateJavaExecDetails(execPath){
    const server = (await DistroAPI.getDistribution()).getServerById(ConfigManager.getSelectedServer())

    const details = await validateSelectedJvm(ensureJavaDirIsRoot(execPath), server.effectiveJavaOptions.supported)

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
                    settingsAboutChangelogTitle.innerHTML = entry.find('title').text()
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
                            settingsAboutChangelogText.innerHTML = currentLang === 'hu_HU' ? hungarianContent : englishContent;
                            versionReleaseNotes.innerHTML = currentLang === 'hu_HU' ? hungarianContent : englishContent;
                        } else {
                            settingsAboutChangelogText.innerHTML = removeH2Tags(content);
                            versionReleaseNotes.innerHTML = removeH2Tags(content);
                        }
                    } else {
                        settingsAboutChangelogText.innerHTML = removeH2Tags(content);
                        versionReleaseNotes.innerHTML = removeH2Tags(content);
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
        settingsUpdateChangelogTitle.innerHTML = data.releaseName
        settingsUpdateChangelogText.innerHTML = data.releaseNotes
        populateVersionInformation(data.version, settingsUpdateVersionValue, settingsUpdateVersionTitle, settingsUpdateVersionCheck)
        
        if(process.platform === 'darwin'){
            settingsUpdateButtonStatus(Lang.queryJS('settings.updateDarwin'), false, () => {
                shell.openExternal(data.darwindownload)
            })
        } else {
            settingsUpdateButtonStatus(Lang.queryJS('settings.download'), true)
        }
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
    const sEls = document.getElementById('settingsContainer').querySelectorAll('[cValue]')
    Array.from(sEls).map((v) => {
        if(v.tagName === 'INPUT'){
            if(v.type === 'text' || v.type === 'number'){
                v.onchange = () => {
                    saveSettingsValues()
                    ConfigManager.save()
                }
            } else if(v.type === 'checkbox'){
                v.onchange = () => {
                    saveSettingsValues()
                    ConfigManager.save()
                }
            }
        } else if(v.tagName === 'DIV' && v.classList.contains('rangeSlider')){
            v.onchange = () => {
                saveSettingsValues()
                ConfigManager.save()
            }
        }
    })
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
    if(first){
        setupSettingsTabs()
        initSettingsValidators()
        prepareUpdateTab()
        bindInstantSave()
    } else {
        await prepareModsTab()
        await prepareCopySettings()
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
