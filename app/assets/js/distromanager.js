const { DistributionAPI, HeliosServer } = require('helios-core/common')

const ConfigManager = require('./configmanager')
const CustomVersions = require('./customversions')

// Old WesterosCraft url.
// exports.REMOTE_DISTRO_URL = 'http://mc.westeroscraft.com/WesterosCraftLauncher/distribution.json'
exports.REMOTE_DISTRO_URL = 'https://client.playclan.net/distribution/1.5.0/distribution.json'

// The game files are served by the same host as the distribution,
// so a failed fetch of it means downloading cannot work either.
class LauncherDistributionAPI extends DistributionAPI {
    // How long the server may take, in milliseconds. Without a saved copy there is nothing else to show, so it gets longer.
    timeLimit = 5000
    timeLimitUnsaved = 60000

    async pullRemote(){
        const saved = await this.pullLocal()
        const answer = super.pullRemote()
        let timer
        const res = await Promise.race([answer, new Promise(resolve => {
            timer = setTimeout(resolve, saved ? this.timeLimit : this.timeLimitUnsaved, null)
        })])
        clearTimeout(timer)
        // A slow server is not a missing one, game files can still come from it.
        this.remoteUnavailable = res != null && res.data == null
        this.savedInUse = res?.data == null && saved != null
        if(res) return res

        console.warn('The distribution takes too long.')
        // On a slow connection it would never be renewed otherwise. The next load reads it.
        answer.then(({ data }) => data && this.writeDistributionToDisk(data))
            .catch(err => console.warn('Could not save the late distribution', err))
        return { data: null }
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