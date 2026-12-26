// Java does not start with more initial memory than maximum. Run with: node scripts/check-memory.js
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const Module = require('module')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-memory-'))
process.env.HOME = process.env.APPDATA = tmp
const load = Module._load
Module._load = function(request, ...rest){
    return request === '@electron/remote' ? { app: { getPath: () => tmp } } : load.call(this, request, ...rest)
}

const ConfigManager = require('../app/assets/js/configmanager')
ConfigManager.load()
ConfigManager.ensureJavaConfig('s', { suggestedMajor: 21 }, null)
for(const [min, max, used] of [['8G', '4G', '4G'], ['4608M', '4G', '4G'], ['4G', '4608M', '4G'], ['3G', '3G', '3G']]){
    ConfigManager.setMinRAM('s', min)
    ConfigManager.setMaxRAM('s', max)
    assert.strictEqual(ConfigManager.getMinRAM('s'), used, `minimum ${min} with maximum ${max}`)
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log('Memory checks passed.')
