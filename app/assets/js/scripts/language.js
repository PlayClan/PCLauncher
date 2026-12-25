/**
 * Script for language.ejs
 */
function markSelectedLanguage(){
    document.getElementById('languageButtonHU').setAttribute('aria-pressed', ConfigManager.getLanguage() === 'hu_HU')
    document.getElementById('languageButtonEN').setAttribute('aria-pressed', ConfigManager.getLanguage() === 'en_US')
}
markSelectedLanguage()

document.getElementById('languageButtonHU').addEventListener('click', e => {
    let sel = 'hu_HU'

    if (ConfigManager.getLanguage() !== sel) {
        Lang.selectLanguage(sel, false)
        Lang.updateDOM()
        ConfigManager.setLanguage(sel)
        markSelectedLanguage()
    }
})

document.getElementById('languageButtonEN').addEventListener('click', e => {
    let sel = 'en_US'

    if (ConfigManager.getLanguage() !== sel) {
        Lang.selectLanguage(sel, false)
        Lang.updateDOM()
        ConfigManager.setLanguage(sel)
        markSelectedLanguage()
    }
})

document.getElementById('languageNext').addEventListener('click', e => {
    ConfigManager.setLanguageAsked(true)
    ConfigManager.save()
    if (ConfigManager.getSelectedAccount() == null) {
        switchView(VIEWS.language, VIEWS.welcome, 500, 500)
    } else {
        if (ConfigManager.getLauncherVersion() !== remote.app.getVersion()) {
            switchView(VIEWS.language, VIEWS.version, 500, 500)
        } else {
            switchView(VIEWS.language, VIEWS.landing, 500, 500)
        }
    }
})