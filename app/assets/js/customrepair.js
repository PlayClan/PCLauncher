const { fork } = require('child_process')
const path = require('path')
const { FullRepair } = require('helios-core/dl')

/**
 * FullRepair for a version the distribution does not list. Its helper process looks the version up
 * in the distribution, so this one starts its own, which answers the same messages.
 */
class CustomRepair extends FullRepair {

    constructor(commonDirectory, minecraftVersion){
        super(commonDirectory)
        this.minecraftVersion = minecraftVersion
    }

    spawnReceiver(){
        this.receiver = fork(path.join(__dirname, 'customrepairreceiver.js'), [this.commonDirectory, this.minecraftVersion], { stdio: 'pipe' })
        for(const stream of [this.receiver.stdout, this.receiver.stderr]){
            stream.setEncoding('utf8')
            stream.on('data', data => console.log(`[CustomRepair] ${data.trim()}`))
        }
    }
}

module.exports = CustomRepair
