// Remembers the icon and title of installed mods, so the list shows them at
// once and still shows them when Modrinth cannot be reached.
const crypto = require('crypto')
const fs     = require('fs-extra')
const path   = require('path')
const { pathToFileURL } = require('url')

const INDEX = 'index.json'
const IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i
const AT_ONCE = 6

// Name and size tell one jar from another, without hashing it just to draw a list.
// A pack mod is known by its Modrinth project instead, it may not be downloaded yet.
function fileId(file){
    return `${path.basename(file).replace(/\.disabled$/, '')}:${fs.statSync(file).size}`
}

// A file cut short by a crash must not count as held.
async function writeWhole(file, data){
    const part = `${file}.${crypto.randomUUID()}.part`
    await fs.writeFile(part, data)
    await fs.rename(part, file)
}

function createCache(dir){
    let index

    function read(){
        if(!index){
            try {
                index = fs.readJsonSync(path.join(dir, INDEX))
            } catch(_) {
                index = {}
            }
        }
        return index
    }

    function iconUrl(name){
        const file = name && path.join(dir, path.basename(name))
        return file && fs.existsSync(file) ? pathToFileURL(file).href : null
    }

    return {
        /** @returns {{title: string, icon: string|null}|null} What is known about a mod. */
        lookup(id){
            const entry = id ? read()[id] : null
            return entry ? { title: entry.title, icon: iconUrl(entry.icon) } : null
        },

        /**
         * Keep what Modrinth said about some mods, fetching icons not held yet.
         *
         * @param {Object} client A Modrinth client.
         * @param {{id: string, title: string, iconUrl: string}[]} mods
         * @param {(id: string) => void} [saved] Called as each one can be shown.
         */
        async remember(client, mods, saved = () => {}){
            await fs.ensureDir(dir)
            const known = read()
            const queue = [...mods]
            const worker = async () => {
                for(let mod = queue.pop(); mod; mod = queue.pop()){
                    const extension = IMAGE.exec(mod.iconUrl ?? '')?.[0].toLowerCase()
                    const name = extension ? crypto.createHash('sha1').update(mod.iconUrl).digest('hex') + extension : null
                    let icon = iconUrl(name) ? name : null
                    if(name && !icon){
                        try {
                            await writeWhole(path.join(dir, name), await client.image(mod.iconUrl))
                            icon = name
                        } catch(_) {
                            // The old picture, if any, is better than none.
                            icon = known[mod.id]?.icon ?? null
                        }
                    }
                    known[mod.id] = { title: mod.title, icon }
                    saved(mod.id)
                }
            }
            await Promise.all(Array.from({ length: AT_ONCE }, worker))
            await writeWhole(path.join(dir, INDEX), JSON.stringify(known))
        }
    }
}

module.exports = { createCache, fileId }
