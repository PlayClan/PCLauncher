// Helper process of customrepair.js. Verifies and downloads Mojang's files for one release.
const fs = require('fs-extra')
const path = require('path')
const { MojangIndexProcessor } = require('helios-core/dl')
const { FullRepairReceiver } = require(path.join(path.dirname(require.resolve('helios-core/dl')), 'dl', 'receivers', 'FullRepairReceiver'))

require('./patientdownload').intoHelios()

const [commonDirectory, minecraftVersion] = process.argv.slice(2)

// The asset list is saved reformatted, so it never matches Mojang's hash again and is asked for
// anew each time. Without a connection the saved one has to do.
class SavedFileProcessor extends MojangIndexProcessor {

    async loadContentWithRemoteFallback(url, file, hash){
        return await super.loadContentWithRemoteFallback(url, file, hash)
            ?? (await fs.pathExists(file) ? fs.readJson(file) : null)
    }

    // helios-core would ask for an ARM file on Windows on ARM, which these old libraries never had.
    validateLibraries(versionJson){
        const libraries = versionJson.libraries.map(lib => lib.natives == null ? lib : {
            ...lib,
            natives: Object.fromEntries(Object.entries(lib.natives).map(([os, name]) => [os, name.replace('${arch}', '64')]))
        })
        return super.validateLibraries({ ...versionJson, libraries })
    }
}

class VanillaReceiver extends FullRepairReceiver {

    async validate(){
        const processor = new SavedFileProcessor(commonDirectory, minecraftVersion)
        this.processors = [processor]
        await processor.init()
        let done = 0
        this.assets = Object.values(await processor.validate(async () => {
            process.send({ response: 'validateProgress', percent: Math.trunc((++done / processor.totalStages()) * 100) })
        })).flat()
        process.send({ response: 'validateComplete', invalidCount: this.assets.length })
    }
}

const receiver = new VanillaReceiver()

process.on('message', async message => {
    try {
        await receiver.execute(message)
    } catch(err) {
        console.error(err)
        process.send({ response: 'error', displayable: await receiver.parseError(err) })
        process.exit(1)
    }
})
process.on('disconnect', () => process.exit(0))
