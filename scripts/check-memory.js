// Memory settings that Java accepts, and a config.json that survives a failed save. Run with: node scripts/check-memory.js
const assert = require('assert')
// The object the config manager writes through, so the checks below can make it fail.
const fs = require('fs-extra')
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

const file = path.join(tmp, 'config.json')
const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).selectedServer
const { writeFileSync, renameSync } = fs
const failWith = code => { throw Object.assign(new Error(code), { code }) }
const cutOff = (target, data) => {
    writeFileSync(target, String(data).slice(0, 40))
    failWith('ENOSPC')
}

ConfigManager.setSelectedServer('old')
ConfigManager.save()
ConfigManager.setSelectedServer('new')
fs.writeFileSync = cutOff
assert.throws(() => ConfigManager.save(), { code: 'ENOSPC' })
assert.strictEqual(saved(), 'old', 'a save that is cut off leaves the old file')

// Windows, with another program holding the file.
fs.writeFileSync = writeFileSync
fs.renameSync = () => failWith('EPERM')
ConfigManager.save()
assert.strictEqual(saved(), 'new', 'a refused rename still saves')

ConfigManager.setSelectedServer('newest')
fs.writeFileSync = (target, ...rest) => (target === file ? cutOff : writeFileSync)(target, ...rest)
assert.throws(() => ConfigManager.save(), { code: 'ENOSPC' })
fs.writeFileSync = writeFileSync
fs.renameSync = renameSync
ConfigManager.load()
assert.strictEqual(ConfigManager.getSelectedServer(), 'newest', 'a damaged file is read from the copy beside it')
assert.strictEqual(saved(), 'newest', 'and repaired')

fs.rmSync(tmp, { recursive: true, force: true })
console.log('Memory and config checks passed.')
