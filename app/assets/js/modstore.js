// What the launcher changes on disk for Modrinth mods.
//
// A mod the player adds is a plain jar in the instance's mods folder. A pack mod
// is never overwritten, file repair would put it straight back. Its newer jar
// sits in modrinth-overrides and modrinth.json says which module it replaces:
//   { "overrides": { "<module id>": { "md5": "<pack jar>", "file": "x.jar", "versionId": "" } } }
const crypto   = require('crypto')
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
        const { overrides, held } = fs.readJsonSync(path.join(instanceDir, STATE))
        return held ? { overrides: overrides || {}, held } : { overrides: overrides || {} }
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
 * releases, a mod on a beta or alpha is offered whatever is newest. Of several copies
 * of one mod only one is offered it: the enabled one, else the newest.
 *
 * @param {Object[]} items Installed mods, each with a sha1.
 * @param {{current: object, releases: object, latest: object}} byHash Modrinth versions keyed by SHA-1.
 */
function planUpdates(items, { current, releases, latest }){
    const updates = []
    const projects = Map.groupBy(items.filter(i => current[i.sha1]), i => current[i.sha1].project_id)
    for(const copies of projects.values()){
        const [item] = copies.sort((a, b) => Boolean(b.enabled) - Boolean(a.enabled)
            || current[b.sha1].date_published.localeCompare(current[a.sha1].date_published))
        const now = current[item.sha1]
        const next = (now.version_type === 'release' ? releases : latest)[item.sha1]
        // Both copies would need the same file name in the mods folder.
        if(item.kind === 'added' && copies.some(c => c.kind === 'added' && current[c.sha1].id === next?.id)) continue
        if(next && next.id !== now.id && next.date_published > now.date_published){
            updates.push({ item, version: next })
        }
    }
    return updates
}

/**
 * The versions that a hotfix came after: 26.4 and 26.4.1 for 26.4.2. Mods are often not
 * marked for the hotfix. Before the year numbers, the third number could change anything.
 */
function beforeHotfix(gameVersion){
    const [, drop, year, hotfix] = /^((\d+)\.\d+)\.(\d+)$/.exec(gameVersion) ?? []
    return year >= 26 ? Array.from({ length: hotfix }, (_, n) => n ? `${drop}.${n}` : drop) : []
}

/** A jar already on disk, in the shape of a Modrinth version, so that both are put in alike. */
const asFile = (item, version = { id: item.path, project_id: item.sha1, dependencies: [], date_published: '' }) => ({ ...version, file: item.path })

/**
 * What becomes of each mod in a version with another Minecraft: a build made for it, the
 * same file where that is the one, or nothing.
 *
 * @param {Object[]} items Mods of the other version, each with a sha1.
 * @param {{current: object, releases: object, latest: object}} byHash As for planUpdates, asked for the new Minecraft.
 * @param {{taken: Set<string>, runsHere: (item: Object) => boolean}} options taken are the projects, or the SHA-1
 *   of unknown files, already there. runsHere is asked about files that Modrinth does not know.
 * @returns {{moves: {item: Object, version: Object}[], dropped: {item: Object, known: boolean}[]}}
 */
function planMove(items, { current, releases, latest }, { taken, runsHere }){
    const seen = new Set(taken)
    const moves = [], dropped = []
    for(const item of items){
        const now = current[item.sha1]
        const project = now?.project_id ?? item.sha1
        if(seen.has(project)) continue
        seen.add(project)
        // A beta that fits is better than no mod at all.
        const next = now && ((now.version_type === 'release' && releases[item.sha1]) || latest[item.sha1])
        if(next) moves.push({ item, version: next.id === now.id ? asFile(item, now) : next })
        else if(!now && runsHere(item)) moves.push({ item, version: asFile(item) })
        else dropped.push({ item, known: Boolean(now) })
    }
    return { moves, dropped }
}

/**
 * The versions to install for one the player picked: it and every required
 * dependency that is not there yet.
 *
 * @param {Map<string, {enabled: boolean}>} installed Installed mods by Modrinth project id.
 * @returns {Promise<{versions: object[]}|{error: 'incompatible'|'disabled'|'missing', project: string}>}
 */
async function resolveInstall(client, version, { loader, gameVersion, installed }){
    const runsHere = found => [].concat(loader).some(l => found.loaders.includes(l))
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
            if(!wanted || !runsHere(wanted) || !wanted.game_versions.includes(gameVersion)){
                wanted = preferredVersion(await client.projectVersions(project, loader, gameVersion))
            }
            if(!wanted){
                // A build shared by several loaders also lists what only the others need.
                const [info] = await client.projects([project]).catch(() => [])
                if(info && !runsHere(info)) continue
                return { error: 'missing', project }
            }
            chosen.add(project)
            versions.push(wanted)
        }
    }
    return { versions }
}

async function copyJar(file, folder){
    const target = path.join(folder, path.basename(file))
    await fs.copy(file, target)
    return target
}

/**
 * Downloads into a scratch folder, or copies a file from asFile, each version once. Nothing the game reads changes yet.
 *
 * @returns {Promise<(version: object) => Promise<string>>} Gives the path of a version's jar.
 */
async function stager(client, instanceDir){
    const root = path.join(instanceDir, STAGING)
    await fs.emptyDir(root)
    const got = new Map()
    return async version => {
        if(!got.has(version.id)){
            const folder = path.join(root, String(got.size))
            got.set(version.id, version.file ? await copyJar(version.file, folder) : await client.download(primaryFile(version), folder))
        }
        return got.get(version.id)
    }
}

/** @param {{version: object, item?: object}[]} entries */
async function stage(client, instanceDir, entries){
    const fetch = await stager(client, instanceDir)
    const staged = []
    for(const entry of entries){
        staged.push({ ...entry, path: await fetch(entry.version) })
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
    return [...libraries.values(), ...plans.map(({ item, versions, builtFor }) => ({ item, version: versions[0], builtFor }))]
}

// How many older versions of one mod are downloaded to be checked.
// shortcut: a mod whose newest version that fits is further back stays as it is, raise this if one does.
const MAX_OLDER = 30

/**
 * The versions worth trying when the newest one cannot go in: older than it, newer than
 * the installed one, newest first. A mod on a release is only offered releases.
 */
function olderVersions(versions, current, newest){
    return versions
        .filter(v => v.date_published < newest.date_published && v.date_published > current.date_published)
        .filter(v => current.version_type !== 'release' || v.version_type === 'release')
        .sort((a, b) => b.date_published.localeCompare(a.date_published))
        .slice(0, MAX_OLDER)
}

/**
 * The set of updates that loads together, each as new as it can be. Every mod starts at
 * its newest version. One that cannot go in is swapped for its next older one and the
 * whole set is checked again.
 *
 * @param {Object[]} items Installed mods, as for checkStaged.
 * @param {{item: Object, version: Object}[]} updates Each mod's newest version.
 * @param {{prepare: Function, older: Function}} steps prepare(item, version) downloads a version
 *   with what it newly needs and gives {files: [{version, path, meta}], builtFor} or {error}.
 *   older(item, newest) lists the versions to fall back to, newest first.
 * @returns {Promise<{ok: Object[], blocked: {item: Object, problem: *}[],
 *   partial: {item: Object, version: Object, problem: *}[]}>} ok is what to commit. blocked
 *   stay as they are, partial got a version older than their newest. A problem is one from
 *   checkStaged, or the error prepare gave, and is about the newest version.
 */
async function fitUpdates(items, updates, environment, { prepare, older }){
    const picks = []
    const reasons = new Map()
    // The first real reason is about the newest version, which is the one to report.
    const note = (item, problem) => {
        if(!reasons.has(item.key) || reasons.get(item.key).kind === 'waits') reasons.set(item.key, problem)
    }
    const stepDown = async pick => {
        pick.older ??= await older(pick.item, pick.newest)
        while(pick.older.length){
            const next = await prepare(pick.item, pick.older.shift())
            if(!next.error){
                Object.assign(pick, next)
                return true
            }
        }
        return false
    }

    for(const { item, version } of updates){
        const pick = { item, newest: version }
        const first = await prepare(item, version)
        if(!first.error){
            picks.push(Object.assign(pick, first))
        } else {
            note(item, first.error)
            if(await stepDown(pick)) picks.push(pick)
        }
    }

    let best = null
    for(;;){
        const files = new Map(picks.flatMap(p => p.files).map(f => [f.version.id, f]))
        const staged = updateEntries(picks.map(p => ({ ...p, versions: p.files.map(f => f.version) })))
            .map(entry => ({ ...files.get(entry.version.id), ...entry }))
        const { ok, blocked } = checkStaged(items, staged, environment)
        const count = ok.filter(e => e.item).length
        if(!best || count > best.count) best = { ok, count }
        const failed = blocked.filter(b => b.entry.item)
        failed.forEach(b => note(b.entry.item, b.problem))

        // One that only waits for another may fit once that one does, so it steps down last.
        const waits = b => b.problem.kind === 'waits'
        let stepped = false
        for(const { entry } of [...failed.filter(b => !waits(b)), ...failed.filter(waits)]){
            stepped = await stepDown(picks.find(p => p.item === entry.item))
            if(stepped) break
        }
        if(!stepped) break
    }
    const done = new Map(best.ok.filter(e => e.item).map(e => [e.item, e.version]))
    const why = item => ({ item, problem: reasons.get(item.key) })
    return {
        ok: best.ok,
        blocked: updates.filter(u => !done.has(u.item)).map(u => why(u.item)),
        partial: updates.filter(u => done.has(u.item) && done.get(u.item).id !== u.version.id)
            .map(u => ({ ...why(u.item), version: done.get(u.item) }))
    }
}

/** Everything that decides whether an update fits. It reads the same before and after updating. */
function updateSet(items, environment){
    const rows = items.map(i => JSON.stringify([i.current?.project_id ?? i.key, i.enabled, (i.update ?? i.current)?.id])).sort()
    // Raise the number when what is remembered about a held version changes.
    return crypto.createHash('sha1').update(JSON.stringify([2, environment, rows])).digest('hex')
}

/**
 * Remember the newest versions that no update could fit, so they are not offered again.
 *
 * @param {Object[]} items Every installed mod, with what was newly added.
 * @param {Object<string, {newest: string, at: string, reason: string}>} mods By project id:
 *   the version that did not fit, the one installed instead and why.
 */
function hold(instanceDir, items, environment, mods){
    const state = load(instanceDir)
    const set = updateSet(items, environment)
    state.held = { set, mods: { ...(state.held?.set === set ? state.held.mods : {}), ...mods } }
    save(instanceDir, state)
}

/**
 * The updates not worth offering: what did not fit before, while nothing that decides it
 * has changed. A new release, another mod, a switch or another loader offers them again.
 *
 * @returns {Map<string, {newest: string, at: string, reason: string}>} By item key.
 */
function heldUpdates(instanceDir, items, environment){
    const { held } = load(instanceDir)
    if(!held || held.set !== updateSet(items, environment)) return new Map()
    return new Map(items
        .map(i => [i, held.mods[i.current?.project_id]])
        .filter(([i, h]) => h && h.newest === i.update?.id && h.at === i.current.id)
        .map(([i, h]) => [i.key, h]))
}

/**
 * The other mods being updated that this version was built for a newer build of than
 * the installed one. Its jar may accept the old build and still not work with it.
 *
 * @param {Object[]} chosen Installed mods being updated, each with its current Modrinth version.
 * @returns {Promise<{project: string, name: string, date: string}[]>}
 */
async function builtFor(client, version, chosen){
    const newer = []
    for(const dep of version.dependencies){
        const other = dep.dependency_type === 'required' && dep.version_id && chosen.find(i => i.current?.project_id === dep.project_id)
        if(!other || other.current.id === dep.version_id) continue
        const { date_published: date } = await client.version(dep.version_id)
        if(date > other.current.date_published) newer.push({ project: dep.project_id, name: other.name, date })
    }
    return newer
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
        for(const entry of [...ok]){
            const left = entry.builtFor?.find(need => !ok.some(e => e.version?.project_id === need.project && !(e.version.date_published < need.date)))
            if(left) block(entry, { kind: 'waits', mod: entry.meta ?? entry.item, target: left.name })
        }
        const after = new Map(before)
        ok.forEach((entry, n) => {
            if(entry.meta && (!entry.item || entry.item.enabled)) after.set(entry.item ? entry.item.key : `new ${n}`, entry.meta)
        })
        const problems = newProblems([...before.values()], [...after.values()], environment)
        if(problems.length === 0) return { ok, blocked }
        const involved = entry => problems.find(p => entry.meta && [p.mod.id, p.target, ...p.mod.provides].includes(entry.meta.id))
        // The jar that declares a clash goes first: the one it complains about may
        // still fit once the clash is gone.
        const declares = entry => problems.find(p => entry.meta && p.mod.id === entry.meta.id)
        let offenders = ok.filter(declares)
        if(!offenders.length) offenders = ok.filter(involved)
        for(const entry of offenders.length ? offenders : [...ok]){
            const problem = declares(entry) || involved(entry) || problems[0]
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
 * @param {{modsDir: string, trash: (file: string) => Promise<boolean>, toPack?: string}} options
 *   toPack names a pack mod that goes back to the pack's own jar: what was downloaded for
 *   it was only there to be checked.
 */
async function commit(instanceDir, staged, { modsDir, trash, toPack }){
    try {
        for(const entry of staged){
            const name = path.basename(entry.path)
            const { item } = entry
            if(toPack && item?.key === toPack) continue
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
        if(toPack) revert(instanceDir, [toPack])
    } finally {
        await discard(instanceDir)
    }
}

module.exports = {
    flattenMods, load, save, overridePaths, revert, prune,
    planUpdates, planMove, beforeHotfix, asFile, resolveInstall, builtFor, olderVersions, fitUpdates, hold, heldUpdates, stager, stage, discard, updateEntries, checkStaged, commit
}
