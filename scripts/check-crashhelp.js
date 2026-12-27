// node scripts/check-crashhelp.js
const assert = require('assert')
const { diagnose } = require('../app/assets/js/crashhelp')

const kind = output => diagnose(output)?.kind ?? null

assert.strictEqual(kind('Exception in thread "Render thread" java.lang.OutOfMemoryError: Java heap space'), 'memory')
assert.strictEqual(kind('Error occurred during initialization of VM\nCould not reserve enough space for 8388608KB object heap'), 'memory')
assert.strictEqual(kind('net.fabricmc.loader.impl.FormattedException: Some of your mods are incompatible with the game or each other!'), 'mods')
assert.strictEqual(kind('[main/ERROR]: Incompatible mods found!'), 'mods')
assert.strictEqual(kind('org.spongepowered.asm.mixin.transformer.throwables.MixinTransformerError: An unexpected critical error was encountered'), 'mods')
assert.strictEqual(kind('java.lang.UnsupportedClassVersionError: net/minecraft/client/main/Main has been compiled by a more recent version'), 'java')
assert.strictEqual(kind('Unrecognized VM option \'UseZGCs\'\nError: Could not create the Java Virtual Machine.'), 'java')
assert.strictEqual(kind('GLFW error 65542: WGL: The driver does not appear to support OpenGL'), 'graphics')
assert.strictEqual(kind('# Problematic frame:\n# C  [nvoglv64.dll+0x1234]'), 'graphics')
// Running out of memory is the cause, whatever fails after it.
assert.strictEqual(kind('java.lang.OutOfMemoryError: Java heap space\norg.spongepowered.asm.mixin.throwables.MixinApplyError'), 'memory')

// Lines a game that runs fine also prints.
assert.strictEqual(kind('[main/WARN]: Mixin apply for mod sodium failed, skipping\n[main/INFO]: Loading 56 mods\n[Render thread/WARN]: GLFW error 65544: Cocoa: regular windows do not have icons'), null)
assert.strictEqual(kind(''), null)

console.log('Crash help checks passed.')
