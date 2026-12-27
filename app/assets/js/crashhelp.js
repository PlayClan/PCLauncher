// The common reasons Minecraft dies, recognised in what it printed last.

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
