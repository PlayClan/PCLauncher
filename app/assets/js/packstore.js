// Shader and texture packs from Modrinth. A pack is a zip in its folder and nothing
// else is recorded: what a file is comes from its SHA-1.
const fs   = require('fs-extra')
const path = require('path')

const { primaryFile, ModrinthError } = require('./modrinth')
const { planUpdates } = require('./modstore')

const PACK_KINDS = {
    shader:  { type: 'shader',       loader: 'iris',      folder: 'shaderpacks' },
    texture: { type: 'resourcepack', loader: 'minecraft', folder: 'resourcepacks' }
}
const STAGING = 'modrinth-pack-staging'
const SHADER_CONFIGS = ['iris.properties', 'oculus.properties']

// Iris and Oculus keep their config as a Java .properties file: ISO-8859-1, with every other character escaped.
const SHADER_CONFIG_ENCODING = 'latin1'
const readShaderName = stored => stored.replace(/\\(?:u([\da-fA-F]{4})|(.))/g, (_, hex, char) => hex ? String.fromCharCode(parseInt(hex, 16)) : char)
const writeShaderName = name => name.replace(/[\\=:#!]|^ /g, '\\$&')
    .replace(/[^\x20-\x7e]/g, char => `\\u${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`)

/** What the distribution downloads by itself, such as shaderpacks/X.zip. */
function shippedFiles(modules){
    return new Set(modules.flatMap(m => [m.rawModule.artifact.path, ...shippedFiles(m.subModules)]).filter(Boolean))
}

/** Only the newest copy of a pack that is here is offered an update. */
function planPackUpdates(items, answers){
    const newest = new Map()
    for(const { project_id: project, date_published: date } of items.map(i => answers.current[i.sha1]).filter(Boolean)){
        if(!(newest.get(project) >= date)) newest.set(project, date)
    }
    return planUpdates(items, answers).filter(({ item }) => {
        const now = answers.current[item.sha1]
        return now.date_published === newest.get(now.project_id)
    })
}

/** Keys of the pack's own zips that stay on disk but have a newer copy beside them. */
function supersededPacks(items){
    return new Set(items.filter(({ shipped, current }) => shipped && current && items.some(other =>
        other.current?.project_id === current.project_id && other.current.date_published > current.date_published
    )).map(i => i.key))
}

/** A name to save a download under that does not land on another file. */
function freeName(isTaken, name, versionNumber){
    const stem = name.replace(/\.zip$/, '')
    const tag = String(versionNumber).replace(/[^\w.+-]/g, '_')
    let free = name
    for(let n = 1; isTaken(free); n++) free = `${stem} (${tag}${n > 1 ? ` ${n}` : ''}).zip`
    return free
}

// The game keeps naming the old file until told otherwise.
function repoint(instanceDir, kind, from, to){
    const rewrite = (file, encoding, change) => {
        if(!fs.existsSync(file)) return
        const text = fs.readFileSync(file, encoding)
        const next = change(text)
        if(next !== text) fs.writeFileSync(file, next, encoding)
    }
    if(kind === 'shader'){
        for(const config of SHADER_CONFIGS){
            rewrite(path.join(instanceDir, 'config', config), SHADER_CONFIG_ENCODING, text => text.replace(/^shaderPack=(.*?)(\r?)$/m,
                (line, name, eol) => readShaderName(name) === from ? `shaderPack=${writeShaderName(to)}${eol}` : line))
        }
    } else {
        rewrite(path.join(instanceDir, 'options.txt'), 'utf8', text => text.replace(/^((?:resourcePacks|incompatibleResourcePacks):)(\[.*\])/gm,
            (line, key, list) => {
                try {
                    return key + JSON.stringify(JSON.parse(list).map(p => p === `file/${from}` ? `file/${to}` : p))
                } catch(_) {
                    return line
                }
            }))
    }
}

/**
 * Download one version of a pack into its folder. With `replaces`, the new file takes
 * over from that one: the game is pointed at it and the old file goes to the trash,
 * unless the distribution would only download it again. With `existing`, a file already
 * in the folder is that version and nothing is downloaded.
 *
 * @param {{shipped: Set<string>, replaces?: string, existing?: string, trash: (file: string) => Promise<boolean>}} options
 * @returns {Promise<string>} The name the pack was saved under.
 */
async function install(client, instanceDir, kind, version, { shipped, replaces = null, existing = null, trash }){
    const { folder } = PACK_KINDS[kind]
    const dir = path.join(instanceDir, folder)
    const staging = path.join(instanceDir, STAGING)
    const keep = shipped.has(`${folder}/${replaces}`)
    const remove = async name => {
        if(!await trash(path.join(dir, name))) throw new ModrinthError('badfile', `${name} could not be removed.`)
    }
    await fs.emptyDir(staging)
    try {
        // It may have been deleted by hand since it was listed.
        let name = existing != null && fs.existsSync(path.join(dir, existing)) ? existing : null
        if(name == null){
            const staged = await client.download(primaryFile(version), staging, 'zip')
            // The pack's own names are taken even before the first start has downloaded them.
            name = freeName(n => (n !== replaces || keep) && (shipped.has(`${folder}/${n}`) || fs.existsSync(path.join(dir, n))),
                path.basename(staged), version.version_number)
            if(name === replaces) await remove(name)
            await fs.move(staged, path.join(dir, name))
        }
        if(replaces != null && name !== replaces){
            // Iris keeps a shader's settings beside it.
            const settings = path.join(dir, `${replaces}.txt`)
            if(kind === 'shader' && fs.existsSync(settings)) await fs.copy(settings, path.join(dir, `${name}.txt`), { overwrite: false })
            repoint(instanceDir, kind, replaces, name)
            if(!keep) await remove(replaces)
        }
        return name
    } finally {
        await fs.remove(staging)
    }
}

module.exports = { PACK_KINDS, SHADER_CONFIG_ENCODING, readShaderName, writeShaderName, shippedFiles, planPackUpdates, supersededPacks, install }
