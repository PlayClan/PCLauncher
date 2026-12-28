const fs   = require('fs-extra')
const { LoggerUtil } = require('helios-core')
const os   = require('os')
const path = require('path')
const FEATURES = require('./features')
const CustomVersions = require('./customversions')

const logger = LoggerUtil.getLogger('ConfigManager')

const sysRoot = process.env.APPDATA || (process.platform == 'darwin' ? process.env.HOME + '/Library/Application Support' : process.env.HOME)

const dataPath = path.join(sysRoot, '.pclauncher')

const { app, safeStorage } = require('@electron/remote')
const launcherDir = app.getPath('userData')

/**
 * Retrieve the absolute path of the launcher directory.
 * 
 * @returns {string} The absolute path of the launcher directory.
 */
exports.getLauncherDirectory = function(){
    return launcherDir
}

/**
 * Get the launcher's data directory. This is where all files related
 * to game launch are installed (common, instances, java, etc).
 * 
 * @returns {string} The absolute path of the launcher's data directory.
 */
exports.getDataDirectory = function(def = false){
    return !def ? config.settings.launcher.dataDirectory : DEFAULT_CONFIG.settings.launcher.dataDirectory
}

/**
 * Set the new data directory.
 * 
 * @param {string} dataDirectory The new data directory.
 */
exports.setDataDirectory = function(dataDirectory){
    config.settings.launcher.dataDirectory = dataDirectory
}

const configPath = path.join(exports.getLauncherDirectory(), 'config.json')
const configPathTemp = `${configPath}.tmp`
const configPathLEGACY = path.join(dataPath, 'config.json')
const firstLaunch = !fs.existsSync(configPath) && !fs.existsSync(configPathLEGACY)

exports.getAbsoluteMinRAM = function(_ram){
    return 1
}

exports.getAbsoluteMaxRAM = function(_ram){
    const mem = os.totalmem()
    const gT16 = mem-(16*1073741824)
    return Math.floor((mem-(gT16 > 0 ? (Number.parseInt(gT16/8) + (16*1073741824)/4) : mem/4))/1073741824)
}

function resolveSelectedRAM(ram) {
    if(ram?.recommended != null) {
        return `${ram.recommended}M`
    } else {
        // Legacy behavior
        const mem = os.totalmem()
        return mem >= (8*1073741824) ? '4G' : (mem >= (6*1073741824) ? '3G' : '2G')
    }
}

/**
 * Three types of values:
 * Static = Explicitly declared.
 * Dynamic = Calculated by a private function.
 * Resolved = Resolved externally, defaults to null.
 */
const DEFAULT_CONFIG = {
    settings: {
        game: {
            resWidth: 1280,
            resHeight: 720,
            fullscreen: false,
            autoConnect: false,
            launchDetached: true,
            pruneBackups: false,
            autoBackup: true
        },
        launcher: {
            allowPrerelease: false,
            allowDiscord: true,
            allowLauncherHide: true,
            allowIPProtection: true,
            openAtLogin: false,
            launchOnStartup: false,
            startupVersion: 'noversion',
            language: 'hu_HU',
            languageAsked: false,
            useModrinth: false,
            checkModUpdates: true,
            launcherVersion: null,
            dataDirectory: dataPath
        }
    },
    newsCache: {
        date: null,
        content: null,
        dismissed: false
    },
    clientToken: null,
    selectedServer: null, // Resolved
    selectedAccount: null,
    favoriteServers: [],
    lastServer: null,
    authenticationDatabase: {},
    modConfigurations: [],
    javaConfig: {},
    customVersions: [],
    // In seconds. The total is kept apart, so it outlives deleted versions.
    playTime: { total: 0, versions: {} }
}

let config = null

// The refresh token signs in for months, so the file holds it encrypted with a key of the system's keychain.
const ENCRYPTED = 'encrypted:'
// What the file holds for each token, so that saving a setting does not encrypt again.
const encryptedTokens = new Map()
// shortcut: Electron deprecates these immediate calls, move to its Async ones when it removes them. They read the same data.

function encryptToken(token){
    // One that could not be decrypted stays in the file as it is.
    if(!token || token.startsWith(ENCRYPTED)) return token
    if(!encryptedTokens.has(token)){
        try {
            // Some Linux desktops have no keychain. The token is then saved as it is.
            if(!safeStorage.isEncryptionAvailable()) return token
            encryptedTokens.set(token, ENCRYPTED + safeStorage.encryptString(token).toString('base64'))
        } catch(err) {
            logger.warn('Could not encrypt the sign-in.', err)
            return token
        }
    }
    return encryptedTokens.get(token)
}

function decryptTokens(){
    for(const { microsoft } of Object.values(config.authenticationDatabase)){
        const stored = microsoft?.refresh_token
        if(!stored?.startsWith(ENCRYPTED)) continue
        try {
            microsoft.refresh_token = safeStorage.decryptString(Buffer.from(stored.slice(ENCRYPTED.length), 'base64'))
            encryptedTokens.set(microsoft.refresh_token, stored)
        } catch(err) {
            logger.warn('Could not decrypt a saved sign-in.', err)
        }
    }
}

/** Whether the saved sign-in of a Microsoft account could be read. If not, the player signs in again. */
exports.canRenew = account => !account.microsoft.refresh_token?.startsWith(ENCRYPTED)

// Persistance Utility Functions

// The file holds sign-in tokens, which other users of the computer must not read. Windows has its own rules for that.
const ONLY_OWNER = 0o600

/**
 * Save the current configuration to a file.
 */
exports.save = function(){
    const json = JSON.stringify(config, (key, value) => key === 'refresh_token' ? encryptToken(value) : value, 4)
    // Write beside the file first, so a crash cannot leave half a file.
    try {
        fs.writeFileSync(configPathTemp, json, { encoding: 'UTF-8', flush: true, mode: ONLY_OWNER })
        fs.renameSync(configPathTemp, configPath)
    } catch(err) {
        // A full disk must not reach the good file.
        if(!['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err
        // Windows refuses while another program holds a file. A written copy stays for load to fall back on.
        logger.warn('Could not replace the configuration file, writing it in place.', err)
        fs.writeFileSync(configPath, json, { encoding: 'UTF-8', mode: ONLY_OWNER })
    }
}

function readConfig(){
    try {
        return JSON.parse(fs.readFileSync(configPath, 'UTF-8'))
    } catch(err) {
        if(!fs.existsSync(configPathTemp)) throw err
        logger.warn('The configuration file is damaged, reading the copy beside it.')
        return JSON.parse(fs.readFileSync(configPathTemp, 'UTF-8'))
    }
}

/**
 * Load the configuration into memory. If a configuration file exists,
 * that will be read and saved. Otherwise, a default configuration will
 * be generated. Note that "resolved" values default to null and will
 * need to be externally assigned.
 */
exports.load = function(){
    let doLoad = true

    if(!fs.existsSync(configPath)){
        // Create all parent directories.
        fs.ensureDirSync(path.join(configPath, '..'))
        if(fs.existsSync(configPathLEGACY)){
            fs.moveSync(configPathLEGACY, configPath)
        } else {
            doLoad = false
            config = DEFAULT_CONFIG
            exports.save()
        }
    }
    if(doLoad){
        let doValidate = false
        try {
            config = readConfig()
            doValidate = true
        } catch (err){
            logger.error(err)
            logger.info('Configuration file contains malformed JSON or is corrupt.')
            logger.info('Generating a new configuration file.')
            fs.ensureDirSync(path.join(configPath, '..'))
            config = DEFAULT_CONFIG
            exports.save()
        }
        if(doValidate){
            config = validateKeySet(DEFAULT_CONFIG, config)
            decryptTokens()
            exports.save()
        }
    }
    // A saved PlayClan account cannot be selected while PlayClan login is off.
    const usable = exports.getAuthAccounts()
    if(config.selectedAccount != null && usable[config.selectedAccount] == null){
        config.selectedAccount = Object.keys(usable)[0] ?? null
        exports.save()
    }
    logger.info('Successfully Loaded')
}

/**
 * @returns {boolean} Whether or not the manager has been loaded.
 */
exports.isLoaded = function(){
    return config != null
}

/**
 * Validate that the destination object has at least every field
 * present in the source object. Assign a default value otherwise.
 * 
 * @param {Object} srcObj The source object to reference against.
 * @param {Object} destObj The destination object.
 * @returns {Object} A validated destination object.
 */
function validateKeySet(srcObj, destObj){
    if(srcObj == null){
        srcObj = {}
    }
    const validationBlacklist = ['authenticationDatabase', 'javaConfig']
    const keys = Object.keys(srcObj)
    for(let i=0; i<keys.length; i++){
        if(typeof destObj[keys[i]] === 'undefined'){
            destObj[keys[i]] = srcObj[keys[i]]
        } else if(typeof srcObj[keys[i]] === 'object' && srcObj[keys[i]] != null && !(srcObj[keys[i]] instanceof Array) && validationBlacklist.indexOf(keys[i]) === -1){
            destObj[keys[i]] = validateKeySet(srcObj[keys[i]], destObj[keys[i]])
        }
    }
    return destObj
}

/**
 * Check to see if this is the first time the user has launched the
 * application. This is determined by the existance of the data path.
 * 
 * @returns {boolean} True if this is the first launch, otherwise false.
 */
exports.isFirstLaunch = function(){
    return firstLaunch
}

/**
 * Returns the name of the folder in the OS temp directory which we
 * will use to extract and store native dependencies for game launch.
 * 
 * @returns {string} The name of the folder.
 */
exports.getTempNativeFolder = function(){
    return 'WCNatives'
}

// System Settings (Unconfigurable on UI)

/**
 * Retrieve the news cache to determine
 * whether or not there is newer news.
 * 
 * @returns {Object} The news cache object.
 */
exports.getNewsCache = function(){
    return config.newsCache
}

/**
 * Set the new news cache object.
 * 
 * @param {Object} newsCache The new news cache object.
 */
exports.setNewsCache = function(newsCache){
    config.newsCache = newsCache
}

/**
 * Set whether or not the news has been dismissed (checked)
 * 
 * @param {boolean} dismissed Whether or not the news has been dismissed (checked).
 */
exports.setNewsCacheDismissed = function(dismissed){
    config.newsCache.dismissed = dismissed
}

/**
 * Retrieve the common directory for shared
 * game files (assets, libraries, etc).
 * 
 * @returns {string} The launcher's common directory.
 */
exports.getCommonDirectory = function(){
    return path.join(exports.getDataDirectory(), 'common')
}

/**
 * Retrieve the instance directory for the per
 * server game directories.
 * 
 * @returns {string} The launcher's instance directory.
 */
exports.getInstanceDirectory = function(){
    return path.join(exports.getDataDirectory(), 'instances')
}

/**
 * Retrieve the launcher's Client Token.
 * There is no default client token.
 * 
 * @returns {string} The launcher's Client Token.
 */
exports.getClientToken = function(){
    return config.clientToken
}

/**
 * Set the launcher's Client Token.
 * 
 * @param {string} clientToken The launcher's new Client Token.
 */
exports.setClientToken = function(clientToken){
    config.clientToken = clientToken
}

/**
 * Retrieve the ID of the selected serverpack.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {string} The ID of the selected serverpack.
 */
exports.getSelectedServer = function(def = false){
    return !def ? config.selectedServer : DEFAULT_CONFIG.clientToken
}

/** Whether only the newest world backups are kept. */
exports.getPruneBackups = function(def = false){
    return !def ? config.settings.game.pruneBackups : DEFAULT_CONFIG.settings.game.pruneBackups
}

exports.setPruneBackups = function(pruneBackups){
    config.settings.game.pruneBackups = pruneBackups
}

/** Whether worlds are backed up before the first start with other mods or another loader. */
exports.getAutoBackup = function(def = false){
    return !def ? config.settings.game.autoBackup : DEFAULT_CONFIG.settings.game.autoBackup
}

exports.setAutoBackup = function(autoBackup){
    config.settings.game.autoBackup = autoBackup
}

/** Ids of the servers the player keeps on top of the server list. */
exports.getFavoriteServers = function(){
    return config.favoriteServers
}

exports.setFavoriteServers = function(ids){
    config.favoriteServers = ids
}

/** The server last joined from the launcher, or null. */
exports.getLastServer = function(){
    return config.lastServer
}

exports.setLastServer = function(server){
    config.lastServer = server
}

/**
 * Set the ID of the selected serverpack.
 * 
 * @param {string} serverID The ID of the new selected serverpack.
 */
exports.setSelectedServer = function(serverID){
    config.selectedServer = serverID
}

/**
 * Get an array of each account currently authenticated by the launcher.
 * 
 * @returns {Array.<Object>} An array of each stored authenticated account.
 */
exports.getAuthAccounts = function(){
    if(FEATURES.playClanLogin){
        return config.authenticationDatabase
    }
    // PlayClan accounts stay saved, but are not offered.
    return Object.fromEntries(Object.entries(config.authenticationDatabase).filter(([, account]) => account.type !== 'playclan'))
}

/**
 * Account names only need their type next to them when a PlayClan account is listed too.
 *
 * @returns {boolean} Whether to show the account type.
 */
exports.showAccountType = function(){
    return Object.values(exports.getAuthAccounts()).some(account => account.type === 'playclan')
}

/**
 * Returns the authenticated account with the given uuid. Value may
 * be null.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @returns {Object} The authenticated account with the given uuid.
 */
exports.getAuthAccount = function(uuid){
    return config.authenticationDatabase[uuid]
}

/**
 * Update the tokens of an authenticated microsoft account.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The new Access Token.
 * @param {string} msAccessToken The new Microsoft Access Token
 * @param {string} msRefreshToken The new Microsoft Refresh Token
 * @param {date} msExpires The date when the microsoft access token expires
 * @param {date} mcExpires The date when the mojang access token expires
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.updateMicrosoftAuthAccount = function(uuid, accessToken, msAccessToken, msRefreshToken, msExpires, mcExpires) {
    config.authenticationDatabase[uuid].accessToken = accessToken
    config.authenticationDatabase[uuid].expiresAt = mcExpires
    config.authenticationDatabase[uuid].microsoft.access_token = msAccessToken
    config.authenticationDatabase[uuid].microsoft.refresh_token = msRefreshToken
    config.authenticationDatabase[uuid].microsoft.expires_at = msExpires
    return config.authenticationDatabase[uuid]
}

exports.updatePlayClanAuthAccount = function(uuid, playcoin, playtime, accessExpires, newUuid) {
    if (newUuid !== uuid) {
        config.authenticationDatabase[newUuid] = config.authenticationDatabase[uuid]
        delete config.authenticationDatabase[uuid]
        if (config.selectedAccount === uuid) {
            config.selectedAccount = newUuid
        }
        exports.save()
        config.authenticationDatabase[newUuid].uuid = newUuid
        config.authenticationDatabase[newUuid].playcoin = playcoin
        config.authenticationDatabase[newUuid].playtime = playtime
        config.authenticationDatabase[newUuid].accessExpires = accessExpires
        return config.authenticationDatabase[newUuid]
    } else {
        config.authenticationDatabase[uuid].uuid = newUuid
        config.authenticationDatabase[uuid].playcoin = playcoin
        config.authenticationDatabase[uuid].playtime = playtime
        config.authenticationDatabase[uuid].accessExpires = accessExpires
        return config.authenticationDatabase[uuid]
    }
}

/**
 * Adds an authenticated microsoft account to the database to be stored.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * @param {string} accessToken The accessToken of the authenticated account.
 * @param {string} name The in game name of the authenticated account.
 * @param {date} mcExpires The date when the mojang access token expires
 * @param {string} msAccessToken The microsoft access token
 * @param {string} msRefreshToken The microsoft refresh token
 * @param {date} msExpires The date when the microsoft access token expires
 * 
 * @returns {Object} The authenticated account object created by this action.
 */
exports.addMicrosoftAuthAccount = function(uuid, accessToken, name, mcExpires, msAccessToken, msRefreshToken, msExpires) {
    config.selectedAccount = uuid
    config.authenticationDatabase[uuid] = {
        type: 'microsoft',
        accessToken,
        username: name.trim(),
        uuid: uuid.trim(),
        displayName: name.trim(),
        expiresAt: mcExpires,
        microsoft: {
            access_token: msAccessToken,
            refresh_token: msRefreshToken,
            expires_at: msExpires
        }
    }
    return config.authenticationDatabase[uuid]
}

exports.addPlayClanAuthAccount = function(uuid, accessToken, name, playcoin, playtime, accessExpires) {
    config.selectedAccount = uuid
    config.authenticationDatabase[uuid] = {
        type: 'playclan',
        accessToken,
        username: name.trim(),
        uuid: uuid.trim(),
        displayName: name.trim(),
        playcoin: playcoin,
        playtime: playtime,
        accessExpires: accessExpires
    }
    return config.authenticationDatabase[uuid]
}

/**
 * Remove an authenticated account from the database. If the account
 * was also the selected account, a new one will be selected. If there
 * are no accounts, the selected account will be null.
 * 
 * @param {string} uuid The uuid of the authenticated account.
 * 
 * @returns {boolean} True if the account was removed, false if it never existed.
 */
exports.removeAuthAccount = function(uuid){
    if(config.authenticationDatabase[uuid] != null){
        delete config.authenticationDatabase[uuid]
        if(config.selectedAccount === uuid){
            const keys = Object.keys(exports.getAuthAccounts())
            if(keys.length > 0){
                config.selectedAccount = keys[0]
            } else {
                config.selectedAccount = null
                config.clientToken = null
            }
        }
        return true
    }
    return false
}

/**
 * Get the currently selected authenticated account.
 * 
 * @returns {Object} The selected authenticated account.
 */
exports.getSelectedAccount = function(){
    return config.authenticationDatabase[config.selectedAccount]
}

/**
 * Set the selected authenticated account.
 * 
 * @param {string} uuid The UUID of the account which is to be set
 * as the selected account.
 * 
 * @returns {Object} The selected authenticated account.
 */
exports.setSelectedAccount = function(uuid){
    let authAcc = config.authenticationDatabase[uuid]
    if(authAcc != null) {
        config.selectedAccount = uuid
    } else {
        for (const [key, value] of Object.entries(config.authenticationDatabase)) {
            if (value.uuid === uuid) {
                config.authenticationDatabase[uuid] = config.authenticationDatabase[key]
                delete config.authenticationDatabase[key]
                exports.save()
                config.selectedAccount = uuid
                authAcc = config.authenticationDatabase[uuid]
                break
            }
        }
    }
    return authAcc
}

/** The player's own versions. Records that are not safe to use are left out. */
exports.getCustomVersions = function(){
    return config.customVersions.filter(CustomVersions.isValid)
}

// Changes go to the whole list, so a record this launcher cannot read is not lost.
exports.addCustomVersion = function(record){
    config.customVersions.push(record)
    exports.save()
}

exports.renameCustomVersion = function(id, name){
    const record = config.customVersions.find(other => other.id === id)
    record.name = CustomVersions.cleanName(name) || CustomVersions.defaultName(record.minecraft, record.loader.type)
    exports.save()
}

exports.setCustomLoaderVersion = function(id, version){
    config.customVersions.find(other => other.id === id).loader.version = version
    exports.save()
}

/** Another version of a modpack may bring another Minecraft, loader and Java. */
exports.updateCustomPack = function(id, changes){
    const record = config.customVersions.find(other => other.id === id)
    // Java 8 does not start with the options for newer ones, nor the other way round. New defaults follow.
    if((record.java > 8) !== (changes.java > 8)) delete config.javaConfig[id]
    Object.assign(record, changes)
    exports.save()
}

/**
 * How a custom version is started, where that differs from the settings for all versions.
 *
 * @returns {{fullscreen?: boolean, width?: number, height?: number, env?: Object<string, string>}}
 */
exports.getLaunchOverrides = function(id){
    return config.customVersions.find(record => record.id === id)?.launch ?? {}
}

exports.clearLaunchOverrides = function(id){
    delete config.customVersions.find(record => record.id === id).launch
    exports.save()
}

/** Takes over how another launcher starts a version. Its Java settings must be there already. */
exports.importLaunchSettings = function(id, { memory, java, args, fullscreen, width, height, env }){
    if(memory) exports.setMaxRAM(id, `${memory}M`)
    // The launcher looks for another one when this does not fit the game.
    if(java) exports.setJavaExecutable(id, java)
    if(args) exports.setJVMOptions(id, args)
    if(fullscreen || width || env){
        config.customVersions.find(record => record.id === id).launch = { ...(fullscreen && { fullscreen }), ...(width && { fullscreen: false, width, height }), ...(env && { env }) }
    }
    exports.save()
}

/** Count the time of a finished game, for its version and in total. */
exports.addPlayTime = function(id, seconds){
    if(!(seconds > 0)) return
    config.playTime.total += seconds
    config.playTime.versions[id] = exports.getPlayTime(id) + seconds
    exports.save()
}

/** @returns {number} The seconds played with a version, or with every version there ever was. */
exports.getPlayTime = id => id == null ? config.playTime.total : config.playTime.versions[id] ?? 0

exports.removeCustomVersion = function(id){
    config.customVersions = config.customVersions.filter(record => record.id !== id)
    delete config.playTime.versions[id]
    if(config.settings.launcher.startupVersion === id){
        config.settings.launcher.startupVersion = 'noversion'
    }
    exports.save()
}

/**
 * Get an array of each mod configuration currently stored.
 * 
 * @returns {Array.<Object>} An array of each stored mod configuration.
 */
exports.getModConfigurations = function(){
    return config.modConfigurations
}

/**
 * Set the array of stored mod configurations.
 * 
 * @param {Array.<Object>} configurations An array of mod configurations.
 */
exports.setModConfigurations = function(configurations){
    config.modConfigurations = configurations
}

/**
 * Get the mod configuration for a specific server.
 * 
 * @param {string} serverid The id of the server.
 * @returns {Object} The mod configuration for the given server.
 */
exports.getModConfiguration = function(serverid){
    const cfgs = config.modConfigurations
    for(let i=0; i<cfgs.length; i++){
        if(cfgs[i].id === serverid){
            return cfgs[i]
        }
    }
    return null
}

/**
 * Set the mod configuration for a specific server. This overrides any existing value.
 * 
 * @param {string} serverid The id of the server for the given mod configuration.
 * @param {Object} configuration The mod configuration for the given server.
 */
exports.setModConfiguration = function(serverid, configuration){
    const cfgs = config.modConfigurations
    for(let i=0; i<cfgs.length; i++){
        if(cfgs[i].id === serverid){
            cfgs[i] = configuration
            return
        }
    }
    cfgs.push(configuration)
}

// User Configurable Settings

// Java Settings

function defaultJavaConfig(effectiveJavaOptions, ram) {
    if(effectiveJavaOptions.suggestedMajor > 8) {
        return defaultJavaConfig17(ram)
    } else {
        return defaultJavaConfig8(ram)
    }
}

function defaultJavaConfig8(ram) {
    return {
        minRAM: resolveSelectedRAM(ram),
        maxRAM: resolveSelectedRAM(ram),
        executable: null,
        jvmOptions: [
            '-XX:+UseConcMarkSweepGC',
            '-XX:+CMSIncrementalMode',
            '-XX:-UseAdaptiveSizePolicy',
            '-Xmn128M'
        ],
    }
}

function defaultJavaConfig17(ram) {
    return {
        minRAM: resolveSelectedRAM(ram),
        maxRAM: resolveSelectedRAM(ram),
        executable: null,
        jvmOptions: [
            '-XX:+UnlockExperimentalVMOptions',
            '-XX:+UseG1GC',
            '-XX:G1NewSizePercent=20',
            '-XX:G1ReservePercent=20',
            '-XX:MaxGCPauseMillis=50',
            '-XX:G1HeapRegionSize=32M'
        ],
    }
}

/**
 * Ensure a java config property is set for the given server.
 * 
 * @param {string} serverid The server id.
 * @param {*} mcVersion The minecraft version of the server.
 */
exports.ensureJavaConfig = function(serverid, effectiveJavaOptions, ram) {
    if(!Object.prototype.hasOwnProperty.call(config.javaConfig, serverid)) {
        config.javaConfig[serverid] = defaultJavaConfig(effectiveJavaOptions, ram)
    }
}

/**
 * Retrieve the minimum amount of memory for JVM initialization. This value
 * contains the units of memory. For example, '5G' = 5 GigaBytes, '1024M' = 
 * 1024 MegaBytes, etc.
 * 
 * @param {string} serverid The server id.
 * @returns {string} The minimum amount of memory for JVM initialization.
 */
exports.getMinRAM = function(serverid){
    const { minRAM, maxRAM } = config.javaConfig[serverid]
    // Java does not start with more initial memory than maximum, and older builds could save that.
    const mb = ram => Number.parseFloat(ram) * (ram.endsWith('G') ? 1024 : 1)
    return mb(minRAM) > mb(maxRAM) ? maxRAM : minRAM
}

/**
 * Set the minimum amount of memory for JVM initialization. This value should
 * contain the units of memory. For example, '5G' = 5 GigaBytes, '1024M' = 
 * 1024 MegaBytes, etc.
 * 
 * @param {string} serverid The server id.
 * @param {string} minRAM The new minimum amount of memory for JVM initialization.
 */
exports.setMinRAM = function(serverid, minRAM){
    config.javaConfig[serverid].minRAM = minRAM
}

/**
 * Retrieve the maximum amount of memory for JVM initialization. This value
 * contains the units of memory. For example, '5G' = 5 GigaBytes, '1024M' = 
 * 1024 MegaBytes, etc.
 * 
 * @param {string} serverid The server id.
 * @returns {string} The maximum amount of memory for JVM initialization.
 */
exports.getMaxRAM = function(serverid){
    return config.javaConfig[serverid].maxRAM
}

/**
 * Set the maximum amount of memory for JVM initialization. This value should
 * contain the units of memory. For example, '5G' = 5 GigaBytes, '1024M' = 
 * 1024 MegaBytes, etc.
 * 
 * @param {string} serverid The server id.
 * @param {string} maxRAM The new maximum amount of memory for JVM initialization.
 */
exports.setMaxRAM = function(serverid, maxRAM){
    config.javaConfig[serverid].maxRAM = maxRAM
}

/**
 * Retrieve the path of the Java Executable.
 * 
 * This is a resolved configuration value and defaults to null until externally assigned.
 * 
 * @param {string} serverid The server id.
 * @returns {string} The path of the Java Executable.
 */
exports.getJavaExecutable = function(serverid){
    return config.javaConfig[serverid].executable
}

/**
 * Set the path of the Java Executable.
 * 
 * @param {string} serverid The server id.
 * @param {string} executable The new path of the Java Executable.
 */
exports.setJavaExecutable = function(serverid, executable){
    config.javaConfig[serverid].executable = executable
}

/**
 * Retrieve the additional arguments for JVM initialization. Required arguments,
 * such as memory allocation, will be dynamically resolved and will not be included
 * in this value.
 * 
 * @param {string} serverid The server id.
 * @returns {Array.<string>} An array of the additional arguments for JVM initialization.
 */
exports.getJVMOptions = function(serverid){
    return config.javaConfig[serverid].jvmOptions
}

/**
 * Set the additional arguments for JVM initialization. Required arguments,
 * such as memory allocation, will be dynamically resolved and should not be
 * included in this value.
 * 
 * @param {string} serverid The server id.
 * @param {Array.<string>} jvmOptions An array of the new additional arguments for JVM 
 * initialization.
 */
exports.setJVMOptions = function(serverid, jvmOptions){
    config.javaConfig[serverid].jvmOptions = jvmOptions
}

// Game Settings

/**
 * Retrieve the width of the game window.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {number} The width of the game window.
 */
exports.getGameWidth = function(def = false){
    return !def ? config.settings.game.resWidth : DEFAULT_CONFIG.settings.game.resWidth
}

/**
 * Set the width of the game window.
 * 
 * @param {number} resWidth The new width of the game window.
 */
exports.setGameWidth = function(resWidth){
    config.settings.game.resWidth = Number.parseInt(resWidth)
}

/**
 * Validate a potential new width value.
 * 
 * @param {number} resWidth The width value to validate.
 * @returns {boolean} Whether or not the value is valid.
 */
exports.validateGameWidth = function(resWidth){
    const nVal = Number.parseInt(resWidth)
    return Number.isInteger(nVal) && nVal >= 0
}

/**
 * Retrieve the height of the game window.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {number} The height of the game window.
 */
exports.getGameHeight = function(def = false){
    return !def ? config.settings.game.resHeight : DEFAULT_CONFIG.settings.game.resHeight
}

/**
 * Set the height of the game window.
 * 
 * @param {number} resHeight The new height of the game window.
 */
exports.setGameHeight = function(resHeight){
    config.settings.game.resHeight = Number.parseInt(resHeight)
}

/**
 * Validate a potential new height value.
 * 
 * @param {number} resHeight The height value to validate.
 * @returns {boolean} Whether or not the value is valid.
 */
exports.validateGameHeight = function(resHeight){
    const nVal = Number.parseInt(resHeight)
    return Number.isInteger(nVal) && nVal >= 0
}

/**
 * Check if the game should be launched in fullscreen mode.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the game is set to launch in fullscreen mode.
 */
exports.getFullscreen = function(def = false){
    return !def ? config.settings.game.fullscreen : DEFAULT_CONFIG.settings.game.fullscreen
}

/**
 * Change the status of if the game should be launched in fullscreen mode.
 * 
 * @param {boolean} fullscreen Whether or not the game should launch in fullscreen mode.
 */
exports.setFullscreen = function(fullscreen){
    config.settings.game.fullscreen = fullscreen
}

/**
 * Check if the game should auto connect to servers.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the game should auto connect to servers.
 */
exports.getAutoConnect = function(def = false){
    return !def ? config.settings.game.autoConnect : DEFAULT_CONFIG.settings.game.autoConnect
}

/**
 * Change the status of whether or not the game should auto connect to servers.
 * 
 * @param {boolean} autoConnect Whether or not the game should auto connect to servers.
 */
exports.setAutoConnect = function(autoConnect){
    config.settings.game.autoConnect = autoConnect
}

/**
 * Check if the game should launch as a detached process.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the game will launch as a detached process.
 */
exports.getLaunchDetached = function(def = false){
    return !def ? config.settings.game.launchDetached : DEFAULT_CONFIG.settings.game.launchDetached
}

/**
 * Change the status of whether or not the game should launch as a detached process.
 * 
 * @param {boolean} launchDetached Whether or not the game should launch as a detached process.
 */
exports.setLaunchDetached = function(launchDetached){
    config.settings.game.launchDetached = launchDetached
}

// Launcher Settings

/**
 * Check if the launcher should download prerelease versions.
 * 
 * @param {boolean} def Optional. If true, the default value will be returned.
 * @returns {boolean} Whether or not the launcher should download prerelease versions.
 */
exports.getAllowPrerelease = function(def = false){
    return !def ? config.settings.launcher.allowPrerelease : DEFAULT_CONFIG.settings.launcher.allowPrerelease
}

/**
 * Change the status of Whether or not the launcher should download prerelease versions.
 * 
 * @param {boolean} launchDetached Whether or not the launcher should download prerelease versions.
 */
exports.setAllowPrerelease = function(allowPrerelease){
    config.settings.launcher.allowPrerelease = allowPrerelease
}

/** Whether the player has agreed to use Modrinth. Nothing asks it for anything before that. */
exports.getUseModrinth = function(def = false){
    return !def ? config.settings.launcher.useModrinth : DEFAULT_CONFIG.settings.launcher.useModrinth
}

exports.setUseModrinth = function(useModrinth){
    config.settings.launcher.useModrinth = useModrinth
}

/** Whether updates of mods, packs and modpacks are looked for without being asked to. */
exports.getCheckModUpdates = function(def = false){
    return !def ? config.settings.launcher.checkModUpdates : DEFAULT_CONFIG.settings.launcher.checkModUpdates
}

exports.setCheckModUpdates = function(checkModUpdates){
    config.settings.launcher.checkModUpdates = checkModUpdates
}

exports.getAllowDiscord = function(def = false){
    return !def ? config.settings.launcher.allowDiscord : DEFAULT_CONFIG.settings.launcher.allowDiscord
}

exports.setAllowDiscord = function(allowDiscord){
    config.settings.launcher.allowDiscord = allowDiscord
}

exports.getAllowLauncherHide = function(def = false){
    return !def ? config.settings.launcher.allowLauncherHide : DEFAULT_CONFIG.settings.launcher.allowLauncherHide
}

exports.setAllowLauncherHide = function(allowLauncherHide){
    config.settings.launcher.allowLauncherHide = allowLauncherHide
}

exports.getAllowIPProtection = function(def = false){
    return !def ? config.settings.launcher.allowIPProtection : DEFAULT_CONFIG.settings.launcher.allowIPProtection
}

exports.setAllowIPProtection = function(allowIPProtection){
    config.settings.launcher.allowIPProtection = allowIPProtection
}

exports.getOpenAtLogin = function(def = false){
    return !def ? config.settings.launcher.openAtLogin : DEFAULT_CONFIG.settings.launcher.openAtLogin
}

exports.setOpenAtLogin = function(value){
    config.settings.launcher.openAtLogin = value
    const app = require('@electron/remote').app
    app.setLoginItemSettings({
        openAtLogin: value,
        path: app.getPath('exe')
    })
}

exports.getLaunchOnStartup = function(def = false){
    return !def ? config.settings.launcher.launchOnStartup : DEFAULT_CONFIG.settings.launcher.launchOnStartup
}

exports.setLaunchOnStartup = function(value){
    config.settings.launcher.launchOnStartup = value
}

exports.getStartupVersion = function(def = false){
    return !def ? config.settings.launcher.startupVersion : DEFAULT_CONFIG.settings.launcher.startupVersion
}

exports.setStartupVersion = function(value){
    config.settings.launcher.startupVersion = value
}

exports.getLanguage = function(def = false){
    return !def ? config.settings.launcher.language : DEFAULT_CONFIG.settings.launcher.language
}

exports.setLanguage = function(language){
    config.settings.launcher.language = language
}

exports.getLanguageAsked = function(def = false){
    return !def ? config.settings.launcher.languageAsked : DEFAULT_CONFIG.settings.launcher.languageAsked
}

exports.setLanguageAsked = function(languageAsked){
    config.settings.launcher.languageAsked = languageAsked
}

exports.getLauncherVersion = function(def = false){
    return !def ? config.settings.launcher.launcherVersion : DEFAULT_CONFIG.settings.launcher.launcherVersion
}

exports.setLauncherVersion = function(launcherVersion){
    config.settings.launcher.launcherVersion = launcherVersion
}