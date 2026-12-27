// The common reasons Minecraft dies, recognised in what it printed last.
const StreamZip = require('node-stream-zip')

// In order: running out of memory often drags other errors with it. Only messages that end
// the game are listed, a warning also appears in logs of games that run fine.
const CAUSES = [
    {
        kind: 'memory',
        tab: 'settingsTabJava',
        pattern: /java\.lang\.OutOfMemoryError|Could not reserve enough space for .*object heap|insufficient memory for the Java Runtime|Too small maximum heap|Initial heap size set to a larger value/
    },
    {
        kind: 'mods',
        tab: 'settingsTabMods',
        pattern: /Incompatible mods? (set )?found|ModResolutionException|net\.fabricmc\.loader\.impl\.FormattedException|DuplicateModsFoundException|MixinApplyError|MixinTransformerError|InvalidMixinException/
    },
    {
        kind: 'java',
        tab: 'settingsTabJava',
        pattern: /UnsupportedClassVersionError|compiled by a more recent version of the Java Runtime|Unrecognized (VM )?option|Could not create the Java Virtual Machine/
    },
    {
        kind: 'graphics',
        // Nothing in the launcher fixes a driver.
        tab: null,
        pattern: /GLFW error 6554[23]|does not appear to support OpenGL|Pixel format not accelerated|# C {2}\[(atio|nvoglv|ig\w*icd)/
    }
]

/**
 * @param {string} output The end of what the game printed.
 * @returns {{kind: string, tab: string?}|null} The likely cause, or null.
 */
exports.diagnose = output => CAUSES.find(cause => cause.pattern.test(output)) ?? null

// What comes after the last of these ended the game. Errors before it are ones it survived.
const FATAL = /^---- .*Crash Report ----|Minecraft has crashed!|Incompatible mods found!|^Exception in thread "main"/gm

// Where a mod loader names the mod itself.
const NAMED = [
    /due to errors, provided by '([\w-]+)'/,
    /\bfrom mod ([\w-]+)/,
    /\bMod '[^'\n]*' \(([\w-]+)\) \S+ (?:requires|is incompatible|breaks|conflicts)/,
    /\bMod ID: '[\w-]+', Requested by: '([\w-]+)'/
]

/**
 * What the error that ended the game says about where it came from, the best clue first.
 *
 * @param {string} output The end of what the game printed.
 * @returns {{id?: string, file?: string}[]} Ids of mods, and class files to look for in them.
 */
function clues(output){
    const start = [...output.matchAll(FATAL)].at(-1)?.index
    if(start == null) return []
    const fatal = output.slice(start)
    const found = NAMED.map(pattern => pattern.exec(fatal)).filter(Boolean).map(match => ({ id: match[1] }))

    // The rest of a crash report repeats the error and lists every mod. The last cause is what went wrong first.
    const causes = fatal.split('A detailed walkthrough of the error')[0].split(/^Caused by: /m).reverse()
    for(const [, frame] of causes.join('\n').matchAll(/^\s*at ([^(\n]+)\(/gm)){
        const place = frame.slice(frame.lastIndexOf('/') + 1)
        const dot = place.lastIndexOf('.')
        // Code that a mod put into a class of the game has the mod in its name on Fabric. Forge names it for its own classes.
        const id = /^\w+\$[a-z]{3}\d{3}\$([\w-]+?)\$/.exec(place.slice(dot + 1)) ?? /^TRANSFORMER\/([\w-]+)@/.exec(frame)
        if(id) found.push({ id: id[1] })
        found.push({ file: `${place.slice(0, dot).replaceAll('.', '/')}.class` })
    }
    return found
}

/** The class files in a jar, and the ids it gives itself for Forge or NeoForge. */
async function readJar(file){
    const zip = new StreamZip.async({ file })
    try {
        const files = new Set(Object.keys(await zip.entries()))
        const toml = ['META-INF/neoforge.mods.toml', 'META-INF/mods.toml'].find(name => files.has(name))
        const sections = toml ? (await zip.entryData(toml)).toString('utf8').split(/^\s*(?=\[\[)/m) : []
        const ids = sections.filter(section => section.startsWith('[[mods]]')).map(section => /^\s*modId\s*=\s*["']([\w-]+)["']/m.exec(section)?.[1])
        return { files, ids }
    } catch(_) {
        return { files: new Set(), ids: [] }
    } finally {
        await zip.close().catch(() => {})
    }
}

/**
 * The mod that the error points to. It is a guess: the fault may lie in another mod, or in none.
 *
 * @template {{path: string, meta: Object?}} T
 * @param {string} output The end of what the game printed.
 * @param {T[]} mods The mods the game ran with. meta is what readModMetadata read.
 * @returns {Promise<T|null>}
 */
exports.findSuspect = async function(output, mods){
    const found = clues(output)
    if(found.length === 0) return null
    const jars = await Promise.all(mods.map(async mod => ({ mod, ...await readJar(mod.path) })))
    for(const { id, file } of found){
        const jar = file
            ? jars.find(({ files }) => files.has(file))
            : jars.find(({ mod, ids }) => ids.includes(id) || mod.meta?.id === id || mod.meta?.provides.includes(id))
                ?? jars.find(({ mod }) => mod.meta?.bundled.some(inner => inner.id === id))
        if(jar) return jar.mod
    }
    return null
}
