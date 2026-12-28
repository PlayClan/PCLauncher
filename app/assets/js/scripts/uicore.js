/**
 * Core UI functions are initialized in this file. This prevents
 * unexpected errors from breaking the core features. Specifically,
 * actions in this file should not require the usage of any internal
 * modules, excluding dependencies.
 */
// Requirements
const $                              = require('jquery')
const {ipcRenderer, shell, webFrame} = require('electron')
const remote                         = require('@electron/remote')
const isDev                          = require('./assets/js/isdev')
const { LoggerUtil }                 = require('helios-core')
const Lang                           = require('./assets/js/langloader')
const FEATURES                       = require('./assets/js/features')

// launcher.css hides the controls of every switched off feature.
document.documentElement.dataset.off = Object.keys(FEATURES).filter(name => !FEATURES[name]).join(' ')

const loggerUICore             = LoggerUtil.getLogger('UICore')
const loggerAutoUpdater        = LoggerUtil.getLogger('AutoUpdater')

// Log deprecation and process warnings.
process.traceProcessWarnings = true
process.traceDeprecation = true

// Disable eval function.
// eslint-disable-next-line
window.eval = global.eval = function () {
    throw new Error('Sorry, this app does not support window.eval().')
}

// Display warning when devtools window is opened.
remote.getCurrentWebContents().on('devtools-opened', () => {
    console.log('%c' + Lang.queryJS('uicore.console1'), 'color: white; -webkit-text-stroke: 4px #a02d2a; font-size: 60px; font-weight: bold')
    console.log('%c' + Lang.queryJS('uicore.console2'), 'font-size: 16px')
    console.log('%c' + Lang.queryJS('uicore.console3'), 'font-size: 16px')
})

// Disable zoom, needed for darwin.
webFrame.setZoomLevel(0)
webFrame.setVisualZoomLevelLimits(1, 1)

// Initialize auto updates in production environments.
let updateCheckListener
// The update a Mac is fetching, so a failed download or install can still offer the disk image.
let macUpdateVersion = null
if(!isDev){
    ipcRenderer.on('autoUpdateNotification', (event, arg, info) => {
        switch(arg){
            case 'checking-for-update':
                loggerAutoUpdater.info('Checking for update..')
                settingsUpdateButtonStatus(Lang.queryJS('uicore.searchForUpdates'), true)
                break
            case 'update-available':
                loggerAutoUpdater.info('New update available', info.version)
                if(process.platform === 'darwin'){
                    macUpdateVersion = info.version
                }
                showUpdateUI(info)
                populateSettingsUpdateInformation(info)
                break
            case 'update-downloaded':
                loggerAutoUpdater.info('Update ' + info.version + ' ready to be installed.')
                // Another check would only stage the same update again.
                clearInterval(updateCheckListener)
                settingsUpdateButtonStatus(Lang.queryJS('uicore.installNow'), false, async () => {
                    if(!await leaveSkin()) return
                    if(process.platform === 'darwin'){
                        // Closing the window does not install on a Mac.
                        ipcRenderer.send('autoUpdateAction', 'installUpdateNow')
                    } else {
                        remote.getCurrentWindow().close()
                    }
                })
                showUpdateUI(info)
                break
            case 'update-not-available':
                loggerAutoUpdater.info('No new update found.')
                settingsUpdateButtonStatus(Lang.queryJS('uicore.noUpdate'))
                break
            case 'ready':
                updateCheckListener = setInterval(() => {
                    ipcRenderer.send('autoUpdateAction', 'checkForUpdate')
                }, 1800000)
                ipcRenderer.send('autoUpdateAction', 'checkForUpdate')
                break
            case 'realerror':
                // A failed check or download must not leave the button busy.
                if(macUpdateVersion != null){
                    const dmg = `https://github.com/PlayClan/PCLauncher/releases/download/v${macUpdateVersion}/PlayClan-Launcher-setup-${macUpdateVersion}-${process.arch === 'arm64' ? 'arm64' : 'x64'}.dmg`
                    settingsUpdateButtonStatus(Lang.queryJS('settings.updateDarwin'), false, () => shell.openExternal(dmg))
                } else {
                    settingsUpdateButtonStatus(Lang.queryJS('settings.searchForUpdate'))
                }
                if(info != null && info.code != null){
                    if(info.code === 'ERR_UPDATER_INVALID_RELEASE_FEED'){
                        loggerAutoUpdater.info('No suitable releases found.')
                    } else if(info.code === 'ERR_XML_MISSED_ELEMENT'){
                        loggerAutoUpdater.info('No releases found.')
                    } else {
                        loggerAutoUpdater.error('Error during update check..', info)
                        loggerAutoUpdater.debug('Error Code:', info.code)
                    }
                }
                break
            default:
                loggerAutoUpdater.info('Unknown argument', arg)
                break
        }
    })
}

/**
 * Send a notification to the main process changing the value of
 * allowPrerelease. If we are running a prerelease version, then
 * this will always be set to true, regardless of the current value
 * of val.
 * 
 * @param {boolean} val The new allow prerelease value.
 */
function changeAllowPrerelease(val){
    ipcRenderer.send('autoUpdateAction', 'allowPrereleaseChange', val)
}

function showUpdateUI(info){
    const updateOverlay = document.getElementById('updateAvailableOverlay')
    const updateText = document.getElementById('updateAvailableText')
    
    if(updateOverlay){
        if(updateText){
             const version = info && info.version ? info.version : ''
             updateText.innerHTML = Lang.queryJS('landing.updateAvailable').replace('{v}', version)
        }
        updateOverlay.style.opacity = '1'
        updateOverlay.style.transform = 'translateY(0)'
        updateOverlay.style.pointerEvents = 'auto'

        updateOverlay.onclick = async () => {
            await prepareSettings()
            switchView(getCurrentView(), VIEWS.settings, 500, 500, () => {
                settingsNavItemListener(document.getElementById('settingsNavUpdate'), false)
            })
        }
    }
}

/* jQuery Example
$(function(){
    loggerUICore.info('UICore Initialized');
})*/

document.addEventListener('readystatechange', function () {
    if (document.readyState === 'interactive'){
        loggerUICore.info('UICore Initializing..')

        setTimeout(() => {
            $('#loadCenterText, #loadingContainer .loadingBar').animate({opacity: 1})
        }, 100)

        // Bind close button.
        Array.from(document.getElementsByClassName('fCb')).map((val) => {
            val.addEventListener('click', e => {
                const window = remote.getCurrentWindow()
                window.close()
            })
        })

        // Bind restore down button.
        Array.from(document.getElementsByClassName('fRb')).map((val) => {
            val.addEventListener('click', e => {
                const window = remote.getCurrentWindow()
                if(window.isMaximized()){
                    window.unmaximize()
                } else {
                    window.maximize()
                }
                document.activeElement.blur()
            })
        })

        // Bind minimize button.
        Array.from(document.getElementsByClassName('fMb')).map((val) => {
            val.addEventListener('click', e => {
                const window = remote.getCurrentWindow()
                window.minimize()
                document.activeElement.blur()
            })
        })

        // Remove focus from social media buttons once they're clicked.
        Array.from(document.getElementsByClassName('mediaURL')).map(val => {
            val.addEventListener('click', e => {
                document.activeElement.blur()
            })
        })

    } else if(document.readyState === 'complete'){

        //266.01
        //170.8
        //53.21
        // Bind progress bar length to length of bot wrapper
        //const targetWidth = document.getElementById("launch_content").getBoundingClientRect().width
        //const targetWidth2 = document.getElementById("server_selection").getBoundingClientRect().width
        //const targetWidth3 = document.getElementById("launch_button").getBoundingClientRect().width

        document.getElementById('launch_details').style.maxWidth = 266.01
        document.getElementById('launch_progress').style.width = 170.8
        document.getElementById('launch_details_right').style.maxWidth = 170.8
        document.getElementById('launch_progress_label').style.width = 53.21
        
    }

}, false)

/**
 * HTML written outside the launcher, such as news, made safe to show. This page can use Node, and
 * the page's script policy does not stop a script inside a frame.
 *
 * @param {string} html
 * @returns {Node[]}
 */
function outsideHTML(html){
    // parseHTML always drops scripts, frames and event handlers. Ids would shadow the page's own names.
    const { body } = Document.parseHTML(html ?? '', { sanitizer: {
        removeElements: ['style', 'link', 'meta', 'base', 'form'],
        attributes: ['class', 'href', 'src', 'alt', 'title']
    } })
    // A file address can name another computer, which Windows would then sign in to. A drawing can hold one too.
    body.querySelectorAll('svg, math').forEach(node => node.remove())
    body.querySelectorAll('[src]').forEach(node => /^https?:/.test(node.src) || node.remove())
    return [...body.childNodes]
}

/**
 * Open web links in the user's default browser.
 */
$(document).on('click', 'a[href^="http"]', function(event) {
    event.preventDefault()
    shell.openExternal(this.href)
})

/**
 * Opens DevTools window if you hold (ctrl + shift + i).
 * This will crash the program if you are using multiple
 * DevTools, for example the chrome debugger in VS Code. 
 */
document.addEventListener('keydown', function (e) {
    if((e.key === 'I' || e.key === 'i') && e.ctrlKey && e.shiftKey){
        let window = remote.getCurrentWindow()
        window.toggleDevTools()
    }
})