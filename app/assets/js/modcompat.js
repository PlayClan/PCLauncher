// Reads what Fabric mods say about each other, so a clash is found before the
// game refuses to start with it.
const AdmZip    = require('adm-zip')
const StreamZip = require('node-stream-zip')

const META = 'fabric.mod.json'

function parseMetadata(buffer){
    // Some mods save the file with a byte order mark.
    const text = buffer.toString('utf8').replace(/^\uFEFF/, '')
    let json
    try {
        json = JSON.parse(text)
    } catch(_) {
        // Fabric accepts raw line breaks inside strings, JSON.parse does not.
        // eslint-disable-next-line no-control-regex
        json = JSON.parse(text.replace(/[\u0000-\u001f]/g, ' '))
    }
    return {
        id: json.id,
        name: json.name || json.id,
        version: String(json.version),
        environment: json.environment || '*',
        depends: json.depends || {},
        breaks: json.breaks || {},
        provides: json.provides || [],
        jars: (json.jars || []).map(j => j.file),
        bundled: []
    }
}

/** Ids and versions of the jars packed inside a jar, at any depth. */
function bundledIn(files, read){
    const found = []
    for(const file of files){
        try {
            const inner = new AdmZip(read(file))
            const meta = parseMetadata(inner.readFile(META))
            if(meta.environment === 'server') continue
            for(const id of [meta.id, ...meta.provides]) found.push({ id, version: meta.version })
            found.push(...bundledIn(meta.jars, name => inner.readFile(name)))
        } catch(_) {
            // A library without metadata is not a mod.
        }
    }
    return found
}

/**
 * @returns {Promise<{id: string, name: string, version: string, environment: string, depends: object, breaks: object, provides: string[], bundled: {id: string, version: string}[]}|null>}
 * The jar's fabric.mod.json, or null when it has none or it cannot be read.
 */
async function readModMetadata(jarPath){
    const zip = new StreamZip.async({ file: jarPath })
    try {
        const meta = parseMetadata(await zip.entryData(META))
        const inner = new Map()
        for(const file of meta.jars){
            inner.set(file, await zip.entryData(file).catch(() => null))
        }
        meta.bundled = bundledIn(meta.jars, file => inner.get(file))
        return meta
    } catch(_) {
        return null
    } finally {
        await zip.close().catch(() => {})
    }
}

function parseVersion(text){
    const match = /^(\d+|[xX*])((?:\.(?:\d+|[xX*]))*)(?:-([0-9A-Za-z.-]*))?(?:\+.*)?$/.exec(text)
    if(!match) return null
    return {
        parts: (match[1] + match[2]).split('.').map(p => /\d/.test(p) ? Number(p) : null),
        pre: match[3] === undefined ? null : match[3].split('.').filter(Boolean)
    }
}

function compareVersions(a, b){
    for(let i = 0; i < Math.max(a.parts.length, b.parts.length); i++){
        const diff = (a.parts[i] ?? 0) - (b.parts[i] ?? 0)
        if(diff) return Math.sign(diff)
    }
    if(a.pre === null || b.pre === null){
        return a.pre === b.pre ? 0 : a.pre === null ? 1 : -1
    }
    for(let i = 0; i < Math.max(a.pre.length, b.pre.length); i++){
        const x = a.pre[i], y = b.pre[i]
        if(x === y) continue
        if(x === undefined || y === undefined) return x === undefined ? -1 : 1
        const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y)
        if(nx !== ny) return nx ? -1 : 1
        return (nx ? Number(x) < Number(y) : x < y) ? -1 : 1
    }
    return 0
}

function matchesOne(version, term){
    if(term === '*') return true
    const [, op, rest] = /^(>=|<=|>|<|=|~|\^)?(.*)$/.exec(term)
    const want = parseVersion(rest)
    if(!want) return null
    if(want.parts.includes(null)){
        return want.parts.every((p, i) => p === null || p === (version.parts[i] ?? 0))
    }
    const order = compareVersions(version, want)
    const same = i => (version.parts[i] ?? 0) === (want.parts[i] ?? 0)
    switch(op){
        case '>=': return order >= 0
        case '<=': return order <= 0
        case '>': return order > 0
        case '<': return order < 0
        case '~': return order >= 0 && same(0) && same(1)
        case '^': return order >= 0 && same(0)
        default: return order === 0
    }
}

/**
 * Test a version against a Fabric predicate: space separated terms all have to
 * hold, and an array holds when any of its entries does.
 *
 * @returns {boolean|null} Null when the version or predicate cannot be understood.
 */
function matches(versionText, predicate){
    const alternatives = [].concat(predicate)
    const version = parseVersion(versionText)
    let unknown = false
    for(const alternative of alternatives){
        const terms = String(alternative).trim().split(/\s+/).filter(Boolean)
        const results = terms.map(term => term === '*' ? true : version ? matchesOne(version, term) : null)
        if(results.includes(false)) continue
        if(!results.includes(null)) return true
        unknown = true
    }
    return unknown ? null : false
}

// Bundled with Java or Fabric Loader itself.
const BUILTIN = { java: 'unknown', mixinextras: 'unknown' }

/**
 * Every constraint that the given set of mods breaks, as the game would see it.
 *
 * @param {Object[]} mods Metadata of every mod that will be loaded.
 * @param {Object<string, string>} environment Versions of minecraft and fabricloader.
 * @returns {{key: string, kind: 'depends'|'missing'|'breaks'|'duplicate', mod: Object, target: string, wants?: string}[]}
 */
function findProblems(mods, environment){
    const present = new Map()
    const problems = []
    const add = (kind, mod, target, wants) => problems.push({ key: `${kind}:${mod.id}:${target}`, kind, mod, target, wants: wants && [].concat(wants).join(' or ') })
    const client = mods.filter(m => m.environment !== 'server')

    for(const [id, version] of Object.entries({ ...BUILTIN, ...environment })){
        present.set(id, [{ version }])
    }
    for(const mod of client){
        if(present.get(mod.id)?.some(c => c.owner?.id === mod.id)) add('duplicate', mod, mod.id)
        for(const id of [mod.id, ...mod.provides]){
            present.set(id, [{ version: mod.version, owner: mod }])
        }
    }
    // A bundled copy only matters when nothing else provides the id, and the game picks the best one.
    const bundled = new Map()
    for(const mod of client){
        for(const { id, version } of mod.bundled ?? []){
            if(present.has(id)) continue
            if(!bundled.has(id)) bundled.set(id, [])
            bundled.get(id).push({ version, owner: mod })
        }
    }
    bundled.forEach((copies, id) => present.set(id, copies))

    for(const mod of client){
        for(const [target, predicate] of Object.entries(mod.depends)){
            const copies = present.get(target)
            if(!copies) add('missing', mod, target, predicate)
            else if(copies.every(c => matches(c.version, predicate) === false)) add('depends', mod, target, predicate)
        }
        for(const [target, predicate] of Object.entries(mod.breaks)){
            const copies = present.get(target)
            if(copies && copies.every(c => c.owner !== mod && matches(c.version, predicate) === true)) add('breaks', mod, target, predicate)
        }
    }
    return problems
}

/**
 * The problems that a change would introduce. What is already broken is not its fault.
 */
function newProblems(before, after, environment){
    const known = new Set(findProblems(before, environment).map(p => p.key))
    return findProblems(after, environment).filter(p => !known.has(p.key))
}

const provides = (item, id) => item.meta && [item.meta.id, ...item.meta.provides, ...item.meta.bundled.map(b => b.id)].includes(id)

/**
 * The smallest changes that make the enabled mods load together: take back an
 * update, turn a needed mod on, or turn a clashing one off. Nothing is deleted.
 *
 * @param {Object[]} items Installed mods: kind, enabled, required, meta, and
 * packMeta on a pack mod that runs from a Modrinth update.
 * @param {Set<string>} [solved] Keys of problems that a download will solve.
 * @returns {{actions: {type: 'revert'|'enable'|'disable', item: Object, problem: Object}[], unfixed: Object[]}}
 */
function planFixes(items, environment, solved = new Set()){
    const state = items.map(item => ({ item, meta: item.meta, packMeta: item.packMeta, enabled: item.enabled, touched: new Set() }))
    const actions = []
    const stuck = new Set(solved)
    const act = (type, entry, problem) => {
        entry.touched.add(type)
        actions.push({ type, item: entry.item, problem })
    }
    for(;;){
        const problems = findProblems(state.filter(e => e.enabled && e.meta).map(e => e.meta), environment)
        const problem = problems.find(p => !stuck.has(p.key))
        if(!problem) return { actions, unfixed: problems.filter(p => !solved.has(p.key)) }

        const owner = state.find(e => e.meta === problem.mod)
        const others = state.filter(e => e !== owner && e.enabled && provides(e, problem.target))
        const involved = [owner, ...others].filter(Boolean)

        const updated = involved.find(e => e.packMeta && !e.touched.has('revert'))
        if(updated){
            updated.meta = updated.packMeta
            updated.packMeta = null
            act('revert', updated, problem)
            continue
        }
        if(problem.kind === 'missing'){
            const off = state.find(e => !e.enabled && !e.touched.has('disable') && provides(e, problem.target))
            if(off){
                off.enabled = true
                act('enable', off, problem)
                continue
            }
        }
        // Turn off what the player added before what the pack ships.
        const rank = e => e.item.kind === 'added' ? 0 : 1
        const victim = involved.filter(e => e.enabled && !e.item.required && !e.touched.has('enable')).sort((a, b) => rank(a) - rank(b))[0]
        if(victim){
            victim.enabled = false
            act('disable', victim, problem)
            continue
        }
        stuck.add(problem.key)
    }
}

module.exports = { readModMetadata, matches, findProblems, newProblems, planFixes }
