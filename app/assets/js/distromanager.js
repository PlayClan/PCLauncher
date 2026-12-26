const { DistributionAPI } = require('helios-core/common')

const ConfigManager = require('./configmanager')

// Old WesterosCraft url.
// exports.REMOTE_DISTRO_URL = 'http://mc.westeroscraft.com/WesterosCraftLauncher/distribution.json'
exports.REMOTE_DISTRO_URL = 'https://api.playclan.net/kliens/1.3.0/distribution.json'

// The game files are served by the same host as the distribution,
// so a failed fetch of it means downloading cannot work either.
class LauncherDistributionAPI extends DistributionAPI {
    async pullRemote(){
        const res = await super.pullRemote()
        this.remoteUnavailable = res.data == null
        return res
    }
}

const api = new LauncherDistributionAPI(
    ConfigManager.getLauncherDirectory(),
    null, // Injected forcefully by the preloader.
    null, // Injected forcefully by the preloader.
    exports.REMOTE_DISTRO_URL,
    false
)

exports.DistroAPI = api