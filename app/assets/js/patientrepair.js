const { fork } = require('child_process')
const path = require('path')
const { FullRepair } = require('helios-core/dl')

/** FullRepair with a helper process of the launcher's own, whose downloads wait when told to. */
class PatientRepair extends FullRepair {

    spawnReceiver(script = 'repairreceiver.js', args = ['FullRepairReceiver']){
        this.receiver = fork(path.join(__dirname, script), args, { stdio: 'pipe' })
        for(const stream of [this.receiver.stdout, this.receiver.stderr]){
            stream.setEncoding('utf8')
            stream.on('data', data => console.log(`[Repair] ${data.trim()}`))
        }
    }
}

module.exports = PatientRepair
