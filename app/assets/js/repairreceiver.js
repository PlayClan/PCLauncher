// Helper process of patientrepair.js: helios-core's own, with downloads that wait when told to.
const path = require('path')

require('./patientdownload').intoHelios()
require(path.join(path.dirname(require.resolve('helios-core/dl')), 'dl', 'receivers', 'ReceiverExecutor'))
