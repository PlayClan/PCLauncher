const fs = require('fs-extra')
const path = require('path')
const toml = require('toml')
const merge = require('lodash.merge')
const { LoggerUtil }         = require('helios-core')

const logger = LoggerUtil.getLogger('LangLoader')

const sysRoot = process.env.APPDATA || (process.platform == 'darwin' ? process.env.HOME + '/Library/Application Support' : process.env.HOME)
const dataPath = path.join(sysRoot, '.pclauncher')
const launcherDir = path.join(sysRoot, 'PlayClan Launcher')

const configPath = path.join(launcherDir, 'config.json')
const configPathLEGACY = path.join(dataPath, 'config.json')
const firstLaunch = !fs.existsSync(configPath) && !fs.existsSync(configPathLEGACY)

let lang

exports.supportedLanguages = [
    {fullName: 'Magyar (HU)', code: 'hu_HU'},
    {fullName: 'English (US)', code: 'en_US'},
]

exports.loadLanguage = function(id){
    lang = merge(lang || {}, toml.parse(fs.readFileSync(path.join(__dirname, '..', 'lang', `${id}.toml`))) || {})
}

exports.query = function(id, placeHolders){
    let query = id.split('.')
    let res = lang
    for(let q of query){
        res = res[q]
    }
    let text = res === lang ? '' : res
    if (placeHolders) {
        Object.entries(placeHolders).forEach(([key, value]) => {
            // As a function, or a "$" in a name would be read as a pattern.
            text = text.replace(`{${key}}`, () => value)
        })
    }
    return text
}

exports.queryJS = function(id, placeHolders){
    return exports.query(`js.${id}`, placeHolders)
}

exports.queryEJS = function(id, placeHolders){
    return exports.query(`ejs.${id}`, placeHolders)
}

exports.setupLanguage = function(){
    // Load Language Files
    if (!firstLaunch) {
        try {
            config = JSON.parse(fs.readFileSync(configPath, 'UTF-8'))
            exports.loadLanguage(config.settings.launcher.language)
        } catch (err){
            logger.error(err)
            logger.info('Configuration file contains malformed JSON or is corrupt.')
            exports.loadLanguage('hu_HU')
        }
    } else {
        exports.loadLanguage('hu_HU')
    }
    // Uncomment this when translations are ready
    //exports.loadLanguage('xx_XX')

    // Load Custom Language File for Launcher Customizer
    exports.loadLanguage('_custom')
}

exports.selectLanguage = function(langCode, reload = true) {
    // Load selected language
    exports.loadLanguage(langCode)
    logger.info(`Language set to ${langCode}`)

    // Update DOM
    if (reload) {
        setTimeout(() => {
            exports.updateDOM()
        }, 500)
    }
}

/**
 * Updates all elements with data-lang attributes in the document
 * @param {Document|Element} root - The root element to search from (defaults to document)
 */
exports.updateDOM = function(root = document) {
    const elements = root.querySelectorAll('[data-lang]')
    
    elements.forEach(element => {
        const langKey = element.getAttribute('data-lang')
        element.innerHTML = exports.queryEJS(langKey)
    })

    const titles = root.querySelectorAll('[data-title]')
    
    titles.forEach(element => {
        const langKey = element.getAttribute('data-title')
        element.title = exports.queryEJS(langKey)
    })

    // Special cases
    $('#shopButtonText').text(exports.queryJS('shop.open')).fadeIn(500)
    refreshServerStatus()
    window.drawSettingsBadge?.()
    window.drawJoinAgain?.()
    window.drawContinue?.()

    const settingsTabUpdate            = document.getElementById('settingsTabUpdate')
    const settingsUpdateTitle          = document.getElementById('settingsUpdateTitle')
    const settingsUpdateVersionCheck   = document.getElementById('settingsUpdateVersionCheck')
    const settingsUpdateVersionTitle   = document.getElementById('settingsUpdateVersionTitle')
    const settingsUpdateVersionValue   = document.getElementById('settingsUpdateVersionValue')
    const settingsUpdateChangelogCont  = settingsTabUpdate.getElementsByClassName('settingsChangelogContainer')[0]

    settingsUpdateTitle.innerHTML = Lang.queryJS('settings.noUpdate')
    settingsUpdateChangelogCont.style.display = 'none'
    populateVersionInformation(remote.app.getVersion(), settingsUpdateVersionValue, settingsUpdateVersionTitle, settingsUpdateVersionCheck)
    settingsUpdateButtonStatus(Lang.queryJS('settings.searchForUpdate'), false, () => {
        if(!isDev){
            ipcRenderer.send('autoUpdateAction', 'checkForUpdate')
            settingsUpdateButtonStatus(Lang.queryJS('settings.searchForUpdate') + '...', true)
        }
    })

    logger.info(`Updated ${elements.length} language elements in the DOM`)
}