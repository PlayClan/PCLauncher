const { DistributionAPI, HeliosServer } = require('helios-core/common')

const ConfigManager = require('./configmanager')
const CustomVersions = require('./customversions')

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

    /** With neither the server nor a saved copy, the player's own versions still work. Nothing is saved, so the next start asks again. */
    async loadDistribution(){
        return super.loadDistribution().catch(err => {
            console.warn('Starting without the official versions.', err)
            return { version: '1.0.0', servers: [] }
        })
    }

    async getDistribution(){
        return this.withCustomVersions(await super.getDistribution())
    }

    async refreshDistributionOrFallback(){
        return this.withCustomVersions(await super.refreshDistributionOrFallback())
    }

    withCustomVersions(distro){
        if(distro != null && distro !== this.listed){
            this.listed = distro
            this.listCustomVersions()
        }
        return distro
    }

    /** Puts the player's own versions after the distribution's. In memory only, never in its file. */
    listCustomVersions(){
        const official = this.distribution.servers.filter(serv => !serv.rawServer.custom)
        const discord = this.distribution.getMainServer()?.rawServer.discord
        this.distribution.servers = official.concat(ConfigManager.getCustomVersions().map(record =>
            new HeliosServer(CustomVersions.toRawServer(record, discord), this.commonDir, this.instanceDir)))
        // A version runs on the Java major it names, never on whatever newer one is installed.
        for(const serv of this.distribution.servers){
            if(serv.rawServer.javaOptions?.suggestedMajor){
                serv.effectiveJavaOptions.supported = `${serv.effectiveJavaOptions.suggestedMajor}.x`
            }
            serv.effectiveJavaOptions.intel = CustomVersions.needsIntelJava(serv.rawServer.minecraftVersion)
        }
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