// What the launcher changes on disk for Modrinth mods.
//
// A mod the player adds is a plain jar in the instance's mods folder. A pack mod
// is never overwritten, file repair would put it straight back. Its newer jar
// sits in modrinth-overrides and modrinth.json says which module it replaces:
//   { "overrides": { "<module id>": { "md5": "<pack jar>", "file": "x.jar", "versionId": "" } } }
const fs       = require('fs-extra')
const path     = require('path')
const { Type } = require('helios-distribution-types')

const { primaryFile, preferredVersion, ModrinthError } = require('./modrinth')
const { newProblems } = require('./modcompat')

const STATE = 'modrinth.json'
const OVERRIDES = 'modrinth-overrides'
const STAGING = 'modrinth-staging'
const DISABLED = '.disabled'
const MOD_TYPES = [Type.ForgeMod, Type.LiteMod, Type.LiteLoader, Type.FabricMod]

/** Every mod module of a distribution server, sub modules included. */
function flattenMods(modules){
    return modules
        .filter(m => MOD_TYPES.includes(m.rawModule.type))
        .flatMap(m => [m, ...flattenMods(m.subModules)])
}

function load(instanceDir){
    try {
        return { overrides: fs.readJsonSync(path.join(instanceDir, STATE)).overrides || {} }
    } catch(_) {
        return { overrides: {} }
    }
}

function save(instanceDir, state){
    const target = path.join(instanceDir, STATE)
    fs.ensureDirSync(instanceDir)
    fs.writeJsonSync(`${target}.tmp`, state, { spaces: 4 })
    fs.renameSync(`${target}.tmp`, target)
}

function overrideFile(instanceDir, entry){
    return path.join(instanceDir, OVERRIDES, path.basename(entry.file))
}

/**
 * The newer jars that stand in for pack jars. An entry only counts while the
 * pack still ships the jar it was made for.
 *
 * @returns {Map<string, string>} Module id to jar path.
 */
function overridePaths(instanceDir, modules){
    const { overrides } = load(instanceDir)
    const paths = new Map()
    for(const mdl of flattenMods(modules)){
        const id = mdl.getVersionlessMavenIdentifier()
        const entry = overrides[id]
        if(entry && entry.md5 === mdl.rawModule.artifact.MD5){
            const file = overrideFile(instanceDir, entry)
            if(fs.existsSync(file)) paths.set(id, file)
        }
    }
    return paths
}

/** Put pack mods back on the pack's own jar. */
function revert(instanceDir, moduleIds){
    const state = load(instanceDir)
    for(const id of moduleIds){
        const entry = state.overrides[id]
        if(!entry) continue
        delete state.overrides[id]
        save(instanceDir, state)
        fs.removeSync(overrideFile(instanceDir, entry))
    }
}

/** Forget overrides the current distribution no longer wants. */
function prune(instanceDir, modules){
    const live = overridePaths(instanceDir, modules)
    revert(instanceDir, Object.keys(load(instanceDir).overrides).filter(id => !live.has(id)))
}

/**
 * Which installed mods have something newer. A mod on a release is only offered
 * releases, a mod on a beta or alpha is offered whatever is newest.
 *
 * @param {Object[]} items Installed mods, each with a sha1.
 * @param {{current: object, releases: object, latest: object}} byHash Modrinth versions keyed by SHA-1.
 */
function planUpdates(items, { current, releases, latest }){
    const updates = []
    for(const item of items){
        const now = current[item.sha1]
        if(!now) continue
        const next = (now.version_type === 'release' ? releases : latest)[item.sha1]
        if(next && next.id !== now.id && next.date_published > now.date_published){
            updates.push({ item, version: next })
        }
    }
    return updates
}

/**
 * The versions to install for one the player picked: it and every required
 * dependency that is not there yet.
 *
 * @param {Map<string, {enabled: boolean}>} installed Installed mods by Modrinth project id.
 * @returns {Promise<{versions: object[]}|{error: 'incompatible'|'disabled'|'missing', project: string}>}
 */
async function resolveInstall(client, version, { loader, gameVersion, installed }){
    const versions = [version]
    const chosen = new Set([version.project_id])
    for(let i = 0; i < versions.length; i++){
        for(const dep of versions[i].dependencies){
            let project = dep.project_id
            if(dep.dependency_type === 'incompatible'){
                if(project && (installed.get(project)?.enabled || chosen.has(project))) return { error: 'incompatible', project }
                continue
            }
            if(dep.dependency_type !== 'required') continue
            let wanted = dep.version_id ? await client.version(dep.version_id) : null
            project = project || wanted?.project_id
            if(!project || chosen.has(project)) continue
            if(installed.has(project)){
                if(!installed.get(project).enabled) return { error: 'disabled', project }
                continue
            }
            if(!wanted || !wanted.loaders.includes(loader) || !wanted.game_versions.includes(gameVersion)){
                wanted = preferredVersion(await client.projectVersions(project, loader, gameVersion))
            }
            if(!wanted) return { error: 'missing', project }
            chosen.add(project)
            versions.push(wanted)
        }
    }
    return { versions }
}

/**
 * Download into a scratch folder, nothing the game reads changes yet.
 *
 * @param {{version: object, item?: object}[]} entries
 */
async function stage(client, instanceDir, entries){
    const root = path.join(instanceDir, STAGING)
    await fs.emptyDir(root)
    const staged = []
    for(const entry of entries){
        const folder = path.join(root, String(staged.length))
        staged.push({ ...entry, path: await client.download(primaryFile(entry.version), folder) })
    }
    return staged
}

function discard(instanceDir){
    return fs.remove(path.join(instanceDir, STAGING))
}

/**
 * One entry for each update and for each new library, new libraries first. A
 * library knows which updates need it.
 *
 * @param {{item: Object, versions: Object[]}[]} plans Each update's version followed by what it newly needs.
 */
function updateEntries(plans){
    const libraries = new Map()
    for(const { item, versions: [, ...needed] } of plans){
        for(const version of needed){
            if(!libraries.has(version.project_id)) libraries.set(version.project_id, { version, neededBy: [] })
            libraries.get(version.project_id).neededBy.push(item.key)
        }
    }
    return [...libraries.values(), ...plans.map(({ item, versions }) => ({ item, version: versions[0] }))]
}

/**
 * Split staged jars into those that fit the other mods and those that do not.
 * Updates that need each other pass together. An update is blocked along with a
 * library it needs, and a library no passing update needs is left out.
 *
 * @param {Object[]} items Installed mods: key, enabled and meta (fabric.mod.json or null).
 * @param {Object[]} staged Staged entries with meta.
 */
function checkStaged(items, staged, environment){
    const before = new Map(items.filter(i => i.enabled && i.meta).map(i => [i.key, i.meta]))
    let ok = [...staged]
    const blocked = []
    const block = (entry, problem) => {
        if(!ok.includes(entry)) return
        ok = ok.filter(e => e !== entry)
        blocked.push({ entry, problem })
    }
    for(;;){
        const after = new Map(before)
        ok.forEach((entry, n) => {
            if(entry.meta && (!entry.item || entry.item.enabled)) after.set(entry.item ? entry.item.key : `new ${n}`, entry.meta)
        })
        const problems = newProblems([...before.values()], [...after.values()], environment)
        if(problems.length === 0) return { ok, blocked }
        const involved = entry => problems.find(p => entry.meta && [p.mod.id, p.target, ...p.mod.provides].includes(entry.meta.id))
        const offenders = ok.filter(involved)
        for(const entry of offenders.length ? offenders : [...ok]){
            const problem = involved(entry) || problems[0]
            block(entry, problem)
            for(const update of ok.filter(e => entry.neededBy?.includes(e.item?.key))) block(update, problem)
        }
        ok = ok.filter(e => !e.neededBy || ok.some(u => e.neededBy.includes(u.item?.key)))
    }
}

/**
 * Move checked jars into place. The old jar goes before the new one arrives:
 * a crash in between leaves a mod missing, not the same mod twice.
 *
 * @param {Object[]} staged
 * @param {{modsDir: string, trash: (file: string) => Promise<boolean>}} options
 */
async function commit(instanceDir, staged, { modsDir, trash }){
    try {
        for(const entry of staged){
            const name = path.basename(entry.path)
            const { item } = entry
            if(item?.kind === 'pack'){
                const state = load(instanceDir)
                const old = state.overrides[item.key]
                const next = { md5: item.md5, file: name, versionId: entry.version.id, version: entry.version.version_number }
                await fs.move(entry.path, overrideFile(instanceDir, next), { overwrite: true })
                state.overrides[item.key] = next
                save(instanceDir, state)
                if(old && old.file !== name) await fs.remove(overrideFile(instanceDir, old))
                continue
            }
            const folder = item ? path.dirname(item.path) : modsDir
            const off = item && item.path.endsWith(DISABLED) ? DISABLED : ''
            const target = path.join(folder, name + off)
            const taken = [path.join(folder, name), path.join(folder, name + DISABLED)]
            if(taken.some(f => f !== item?.path && fs.existsSync(f))){
                throw new ModrinthError('badfile', `${name} is already in the mods folder.`)
            }
            if(item && !await trash(item.path)){
                throw new ModrinthError('badfile', `${path.basename(item.path)} could not be removed.`)
            }
            await fs.move(entry.path, target)
        }
    } finally {
        await discard(instanceDir)
    }
}

module.exports = {
    flattenMods, load, save, overridePaths, revert, prune,
    planUpdates, resolveInstall, stage, discard, updateEntries, checkStaged, commit
}
