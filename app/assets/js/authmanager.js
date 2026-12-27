/**
 * AuthManager
 * 
 * This module aims to abstract login procedures. Results from Mojang's REST api
 * are retrieved through our Mojang module. These results are processed and stored,
 * if applicable, in the config using the ConfigManager. All login procedures should
 * be made through this module.
 * 
 * @module authmanager
 */
// Requirements
const ConfigManager          = require('./configmanager')
const { LoggerUtil }         = require('helios-core')
const { RestResponseStatus } = require('helios-core/common')
const { MicrosoftAuth, MicrosoftErrorCode } = require('helios-core/microsoft')
const { AZURE_CLIENT_ID }    = require('./ipcconstants')
const { v5: uuidv5 }         = require('uuid');
const https                  = require('https')

const log = LoggerUtil.getLogger('AuthManager')

// Functions

const AUTH_MODE = { FULL: 0, MS_REFRESH: 1 }

// The Minecraft token lasts a day. Renew once less than this is left, so a game starts with a long session.
const RENEW_MARGIN_MS = 12 * 60 * 60 * 1000
const RENEW_TIMEOUT_MS = 15000
// Renewals in progress by uuid. Startup, the timer and the launch button all ask.
const renewals = new Map()

exports.isAPIUnavailable = false


/**
 * Perform the full MS Auth flow in a given mode.
 * 
 * AUTH_MODE.FULL = Full authorization for a new account.
 * AUTH_MODE.MS_REFRESH = Full refresh authorization.
 * 
 * @param {string} entryCode FULL-AuthCode. MS_REFRESH=refreshToken
 * @param {*} authMode The auth mode.
 * @returns An object with all auth data. Rejects with { code, signInAgain }, where signInAgain
 * is true when Microsoft no longer accepts the saved sign-in.
 */
async function fullMicrosoftAuthFlow(entryCode, authMode) {
    try {

        const accessTokenResponse = await MicrosoftAuth.getAccessToken(entryCode, authMode === AUTH_MODE.MS_REFRESH, AZURE_CLIENT_ID)
        if(accessTokenResponse.responseStatus === RestResponseStatus.ERROR) {
            const reason = accessTokenResponse.error?.response?.body?.error
            return Promise.reject({
                code: accessTokenResponse.microsoftErrorCode,
                signInAgain: reason === 'invalid_grant' || reason === 'interaction_required'
            })
        }
        const accessToken = accessTokenResponse.data
        const accessTokenRaw = accessToken.access_token

        const xblResponse = await MicrosoftAuth.getXBLToken(accessTokenRaw)
        if(xblResponse.responseStatus === RestResponseStatus.ERROR) {
            return Promise.reject({ code: xblResponse.microsoftErrorCode })
        }
        const xstsResonse = await MicrosoftAuth.getXSTSToken(xblResponse.data)
        if(xstsResonse.responseStatus === RestResponseStatus.ERROR) {
            return Promise.reject({ code: xstsResonse.microsoftErrorCode })
        }
        const mcTokenResponse = await MicrosoftAuth.getMCAccessToken(xstsResonse.data)
        if(mcTokenResponse.responseStatus === RestResponseStatus.ERROR) {
            return Promise.reject({ code: mcTokenResponse.microsoftErrorCode })
        }
        const mcProfileResponse = await MicrosoftAuth.getMCProfile(mcTokenResponse.data.access_token)
        if(mcProfileResponse.responseStatus === RestResponseStatus.ERROR) {
            return Promise.reject({ code: mcProfileResponse.microsoftErrorCode })
        }
        return {
            accessToken,
            accessTokenRaw,
            xbl: xblResponse.data,
            xsts: xstsResonse.data,
            mcToken: mcTokenResponse.data,
            mcProfile: mcProfileResponse.data
        }
    } catch(err) {
        log.error(err)
        return Promise.reject({ code: MicrosoftErrorCode.UNKNOWN })
    }
}

/**
 * Calculate the expiry date. Advance the expiry time by 10 seconds
 * to reduce the liklihood of working with an expired token.
 * 
 * @param {number} nowMs Current time milliseconds.
 * @param {number} epiresInS Expires in (seconds)
 * @returns 
 */
function calculateExpiryDate(nowMs, epiresInS) {
    return nowMs + ((epiresInS-10)*1000)
}

/**
 * Add a Microsoft account. This will pass the provided auth code to Mojang's OAuth2.0 flow.
 * The resultant data will be stored as an auth account in the configuration database.
 * 
 * @param {string} authCode The authCode obtained from microsoft.
 * @returns {Promise.<Object>} Promise which resolves the resolved authenticated account object.
 */
exports.addMicrosoftAccount = async function(authCode) {

    const fullAuth = await fullMicrosoftAuthFlow(authCode, AUTH_MODE.FULL)

    // Advance expiry by 10 seconds to avoid close calls.
    const now = new Date().getTime()

    const ret = ConfigManager.addMicrosoftAuthAccount(
        fullAuth.mcProfile.id,
        fullAuth.mcToken.access_token,
        fullAuth.mcProfile.name,
        calculateExpiryDate(now, fullAuth.mcToken.expires_in),
        fullAuth.accessToken.access_token,
        fullAuth.accessToken.refresh_token,
        calculateExpiryDate(now, fullAuth.accessToken.expires_in)
    )
    ConfigManager.save()

    return ret
}

/**
 * Remove a Microsoft account. It is expected that the caller will invoke the OAuth logout
 * through the ipc renderer.
 * 
 * @param {string} uuid The UUID of the account to be removed.
 * @returns {Promise.<void>} Promise which resolves to void when the action is complete.
 */
exports.removeMicrosoftAccount = async function(uuid){
    try {
        ConfigManager.removeAuthAccount(uuid)
        ConfigManager.save()
        return Promise.resolve()
    } catch (err){
        log.error('Error while removing account', err)
        return Promise.reject(err)
    }
}

exports.removePlayClanAccount = async function(uuid){
    try {
        ConfigManager.removeAuthAccount(uuid)
        ConfigManager.save()
        return Promise.resolve()
    } catch (err){
        log.error('Error while removing account', err)
        return Promise.reject(err)
    }
}

function generateOfflinePlayerUUID(playerName) {
    // Namespace UUID for version 5 (v5) UUIDs can be any valid UUID;
    // here using URL namespace as a placeholder.
    const NAMESPACE = '1b671a64-40d5-491e-99b0-da01ff1f3341';

    // Concatenating the specific player identifier string.
    const name = "OfflinePlayer:" + playerName;

    // Generating and returning the UUID.
    return uuidv5(name, NAMESPACE);
}

exports.addPlayClanAccount = async function(authCode) {

    const formData = new FormData()
    formData.append('type', 'request')
    formData.append('data', 'all')

    const fullAuth = await fetch('https://playclan.net/shop/api', {
        method: "POST",
        body: formData,
        headers: {
            'Authorization': `Bearer ${authCode}`
        }
    }).then(response => {
        return response.json()
    }).then(data => {
        return data
    })

    const ret = ConfigManager.addPlayClanAuthAccount(
        generateOfflinePlayerUUID(fullAuth.data.request.name),
        authCode,
        fullAuth.data.request.name,
        fullAuth.data.request.playcoin,
        fullAuth.data.request.jatekido,
        fullAuth.response["token-expiry"]
    )
    ConfigManager.save()

    return ret
}

/**
 * Get new tokens with the saved refresh token. Every renewal also returns a new refresh token,
 * so the sign-in keeps working as long as the launcher is used.
 * 
 * @returns {Promise.<'valid'|'expired'|'offline'|number>} 'expired' means the user has to sign in again.
 * 'offline' means the renewal failed for now and the Minecraft token is out of date. A MicrosoftErrorCode
 * means the same, with a reason that lies in the account.
 */
async function renewMicrosoftAccount(account){
    if(!ConfigManager.canRenew(account)) return 'expired'
    const now = Date.now()
    let timer
    try {
        const res = await Promise.race([
            fullMicrosoftAuthFlow(account.microsoft.refresh_token, AUTH_MODE.MS_REFRESH),
            new Promise((_resolve, reject) => timer = setTimeout(reject, RENEW_TIMEOUT_MS, new Error('Renewal timed out.')))
        ])
        ConfigManager.updateMicrosoftAuthAccount(
            account.uuid,
            res.mcToken.access_token,
            res.accessToken.access_token,
            res.accessToken.refresh_token,
            calculateExpiryDate(now, res.accessToken.expires_in),
            calculateExpiryDate(now, res.mcToken.expires_in)
        )
        ConfigManager.save()
        return 'valid'
    } catch(err) {
        if(err.signInAgain) {
            return 'expired'
        }
        log.warn('Unable to renew the Microsoft sign-in, will try again later.', err)
        // UNKNOWN is 0, so it counts as offline too.
        return Date.now() < account.expiresAt ? 'valid' : err.code || 'offline'
    } finally {
        clearTimeout(timer)
    }
}

/**
 * Validate the selected Microsoft account, renewing its tokens when the Minecraft token
 * is close to its end.
 * 
 * @returns {Promise.<'valid'|'expired'|'offline'|number>} See renewMicrosoftAccount.
 */
async function validateSelectedMicrosoftAccount(){
    const current = ConfigManager.getSelectedAccount()
    if(Date.now() < current.expiresAt - RENEW_MARGIN_MS) {
        return 'valid'
    }
    if(!renewals.has(current.uuid)) {
        renewals.set(current.uuid, renewMicrosoftAccount(current).finally(() => renewals.delete(current.uuid)))
    }
    return renewals.get(current.uuid)
}

async function validateSelectedPlayClanAccount(){
    const current = ConfigManager.getSelectedAccount()

    let isServerDown = false;
    
    const formData = new FormData()
    formData.append('type', 'request')
    formData.append('data', 'all')

    const responseData = await fetch('https://playclan.net/shop/api', {
        method: "POST",
        body: formData,
        headers: {
            'Authorization': `Bearer ${current.accessToken}`
        }
    }).then(response => {
        if (response.ok) {
            return response.json()
        }
        throw new Error('Sikertelen kommunikáció a szerverrel.');
    }).then(data => {
        return data
    }).catch((_error) => {
        console.log(_error)
        isServerDown = true;
        return null
    });

    exports.isAPIUnavailable = isServerDown

    if (responseData && responseData.response && responseData.response.status == 1) {
        ConfigManager.updatePlayClanAuthAccount(
            current.uuid,
            responseData.data.request.playcoin,
            responseData.data.request.jatekido,
            responseData.response["token-expiry"],
            generateOfflinePlayerUUID(responseData.data.request.name),
        )
        ConfigManager.save()

        if (ConfigManager.getAllowIPProtection()) {
            const ipFormData = new FormData()
            ipFormData.append('type', 'request')
            ipFormData.append('data', 'ip')
    
            const ipResponse = await fetch('https://playclan.net/shop/api', {
                method: "POST",
                body: ipFormData,
                headers: {
                    'Authorization': `Bearer ${current.accessToken}`
                }
            }).then(response => {
                return response.json()
            }).then(data => {
                return data
            })
    
            if (ipResponse.data.request !== null && 
                ipResponse.data.request !== 0 && 
                ipResponse.data.request !== "" && 
                ipResponse.data.request !== undefined) {
    
                const ipUpdateFormData = new FormData()
                ipUpdateFormData.append('type', 'update')
                ipUpdateFormData.append('data', 'ip')
                ipUpdateFormData.append('ip', ipResponse.response["token-ip"]);
    
                await fetch('https://playclan.net/shop/api', {
                    method: "POST",
                    body: ipUpdateFormData,
                    headers: {
                        'Authorization': `Bearer ${current.accessToken}`
                    }
                })
            }
        }
        return true
    } else {
        if (isServerDown) {
            return true
        }
        return false
    }
}

// Node's https, since a page request to Mojang would be subject to CORS.
function getNameChangeInfo(accessToken){
    return new Promise(resolve => {
        const headers = { Authorization: `Bearer ${accessToken}` }
        https.get(`${MicrosoftAuth.MC_PROFILE_ENDPOINT}/namechange`, { headers, timeout: 10000 }, res => {
            let body = ''
            res.on('data', chunk => body += chunk)
            res.on('end', () => {
                try {
                    resolve(res.statusCode === 200 ? JSON.parse(body) : null)
                } catch(err) {
                    resolve(null)
                }
            })
        }).on('timeout', function(){ this.destroy() }).on('error', () => resolve(null))
    })
}

// The Minecraft profiles loaded in this run by uuid, null for one that could not be.
const profiles = new Map()
const activeOf = list => list?.find(item => item.state === 'ACTIVE')

/** The id in the address of a skin or cape, or null for any other address. */
exports.textureId = url => /^https?:\/\/textures\.minecraft\.net\/texture\/([0-9a-f]{1,64})$/.exec(url)?.[1] ?? null

/** @returns {Object|null|undefined} Null when it could not be loaded, undefined while that is not known. */
exports.getProfile = uuid => profiles.get(uuid)

/** Pictures by texture change at once, while those by player lag behind a new skin for hours. */
exports.pictureId = account => exports.textureId(activeOf(profiles.get(account.uuid)?.skins)?.url) ?? account.uuid

/** Store what a fresh Minecraft profile says about an account. */
exports.keepProfile = function(account, profile){
    profiles.set(account.uuid, profile)
    account.details = {
        ...account.details,
        skinModel: activeOf(profile.skins)?.variant,
        cape: activeOf(profile.capes)?.alias ?? ''
    }
    ConfigManager.save()
}

/**
 * Facts for the account screen. They are kept on the account, so the last known ones
 * still show while offline or after its session has run out.
 *
 * @param {Object} account A stored Microsoft account.
 * @returns {Promise.<Object>} skinModel, cape ('' for none), createdAt, nameChangedAt, nameChangeAllowed.
 */
exports.fetchMicrosoftAccountDetails = async function(account){
    const [profile, nameChange] = await Promise.all([
        MicrosoftAuth.getMCProfile(account.accessToken),
        getNameChangeInfo(account.accessToken)
    ])

    if(profile.responseStatus === RestResponseStatus.SUCCESS) exports.keepProfile(account, profile.data)
    else if(!profiles.has(account.uuid)) profiles.set(account.uuid, null)
    const details = { ...account.details }
    if(nameChange != null) {
        details.createdAt = nameChange.createdAt
        details.nameChangedAt = nameChange.changedAt
        details.nameChangeAllowed = nameChange.nameChangeAllowed
    }

    account.details = details
    ConfigManager.save()
    return details
}

/**
 * Validate the selected auth account.
 * 
 * @returns {Promise.<'valid'|'expired'|'offline'|number>} See renewMicrosoftAccount.
 */
exports.validateSelected = async function(){
    const current = ConfigManager.getSelectedAccount()

    if(current.type === 'microsoft') {
        return await validateSelectedMicrosoftAccount()
    } else if(current.type === 'playclan') {
        return await validateSelectedPlayClanAccount() ? 'valid' : 'expired'
    }
    
}
