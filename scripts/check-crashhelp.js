// node scripts/check-crashhelp.js
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const AdmZip = require('adm-zip')
const { diagnose, findSuspect } = require('../app/assets/js/crashhelp')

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

// The shapes below are what Minecraft 26.2 with Fabric and 26.4.1 with Forge print.
const REPORT = '---- Minecraft Crash Report ----\n// Oops.\n\nDescription: Unexpected error\n\n'
const REST = '\n\nA detailed walkthrough of the error, its code path and all known details is as follows:\n'

async function suspects(){
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-crashhelp-'))
    const mod = (id, files, { toml = false, ...meta } = {}) => {
        const zip = new AdmZip()
        for(const file of files) zip.addFile(file, Buffer.from(''))
        if(toml) zip.addFile('META-INF/mods.toml', Buffer.from(`modLoader="javafml"\n[[mods]]\nmodId="${id}"\n[[dependencies.${id}]]\n    modId="minecraft"\n`))
        zip.writeZip(path.join(tmp, `${id}.jar`))
        return { name: id, path: path.join(tmp, `${id}.jar`), meta: toml ? null : { id, provides: [], bundled: [], ...meta } }
    }
    const mods = [
        mod('good', ['net/good/Good.class']),
        mod('tick-crash', ['net/bad/Tick.class'], { provides: ['old-tick'], bundled: [{ id: 'inner', version: '1' }] }),
        mod('call', ['net/bad/call/Work.class', 'net/bad/call/Work$1.class']),
        mod('forgetick', ['net/bad/ftick/Main.class'], { toml: true }),
        { name: 'broken', path: path.join(tmp, 'gone.jar'), meta: null }
    ]
    const suspect = async output => (await findSuspect(output, mods))?.name ?? null
    const survived = 'java.lang.RuntimeException: only a warning\n\tat knot//net.good.Good.go(Good.java:1)\n'
    try {
        assert.strictEqual(await suspect(`${survived}${REPORT}java.lang.RuntimeException: Could not execute entrypoint stage 'main' due to errors, provided by 'tick-crash' at 'net.bad.Main'!\n\tat net.fabricmc.loader.impl.FabricLoaderImpl.invokeEntrypoints(FabricLoaderImpl.java:411)`), 'tick-crash')
        assert.strictEqual(await suspect(`${survived}[Render thread/ERROR]: Minecraft has crashed!\nnet.fabricmc.loader.impl.FormattedException: x\nCaused by: org.spongepowered.asm.mixin.throwables.MixinApplyError: Mixin [a.mixins.json:B from mod inner] from phase [DEFAULT]`), 'tick-crash', 'a mod inside another')
        assert.strictEqual(await suspect(`${survived}${REPORT}java.lang.NullPointerException: tick\n\tat knot//net.minecraft.client.Minecraft.handler$zzb001$tick-crash$onTick(Minecraft.java:3122)\n\tat knot//net.good.Good.run(Good.java:2)${REST}`), 'tick-crash')
        assert.strictEqual(await suspect(`${survived}${REPORT}net.minecraft.IdentifierException: x\n\tat knot//net.minecraft.resources.Identifier.parse(Identifier.java:1)\n\tat knot//net.bad.call.Work$1.go(Work.java:1)${REST}`), 'call')
        assert.strictEqual(await suspect(`${REPORT}java.lang.Error: x\n\tat TRANSFORMER/minecraft@26.4.1/net.minecraft.A.b(A.java:1) ~[client.jar!/:?]\n\tat TRANSFORMER/forgetick@1.0/net.bad.ftick.Main.lambda$new$1(Main.java:1) ~[forge-tick.jar!/:?]`), 'forgetick')
        assert.strictEqual(await suspect(`${REPORT}java.lang.RuntimeException: outer\n\tat knot//net.good.Good.go(Good.java:1)\nCaused by: java.lang.Error: inner\n\tat knot//net.bad.call.Work.go(Work.java:1)\n`), 'call', 'the first thing that went wrong')
        // Nothing points at a mod, or only at what the game survived.
        assert.strictEqual(await suspect(survived), null)
        assert.strictEqual(await suspect(`${survived}${REPORT}java.lang.Error: x\n\tat knot//net.minecraft.A.b(A.java:1)${REST}\tat knot//net.good.Good.go(Good.java:1)`), null)
        assert.strictEqual(await suspect(''), null)
    } finally {
        fs.rmSync(tmp, { recursive: true })
    }
}

process.exitCode = 1
suspects().then(() => {
    process.exitCode = 0
    console.log('Crash help checks passed.')
})
