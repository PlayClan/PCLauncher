const PatientRepair = require('./patientrepair')

/**
 * FullRepair for a version the distribution does not list. Its helper process looks the version up
 * in the distribution, so this one starts its own, which answers the same messages.
 */
class CustomRepair extends PatientRepair {

    constructor(commonDirectory, minecraftVersion){
        super(commonDirectory)
        this.minecraftVersion = minecraftVersion
    }

    spawnReceiver(){
        super.spawnReceiver('customrepairreceiver.js', [this.commonDirectory, this.minecraftVersion])
    }
}

module.exports = CustomRepair
