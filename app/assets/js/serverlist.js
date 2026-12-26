const fs = require('fs')
const path = require('path')

// The closed PlayClan server's addresses, with any subdomain and port.
const PLAYCLAN_ADDRESS = /(^|\.)playclan\.(net|hu)\.?(:\d+)?$/i

// NBT tag types with a fixed payload size, and arrays by the size of one item.
const FIXED_SIZE = { 1: 1, 2: 2, 3: 4, 4: 8, 5: 4, 6: 8 }
const ARRAY_ITEM_SIZE = { 7: 1, 11: 4, 12: 8 }

/**
 * Drop PlayClan entries from the contents of Minecraft's servers.dat (uncompressed NBT).
 * Every other byte is kept as it was. Throws if the data is not valid NBT.
 *
 * @param {Buffer} buf The file contents.
 * @returns {Buffer} The same buffer when there is nothing to drop.
 */
function withoutPlayClanServers(buf){
    let pos = 0
    const u8 = () => buf.readUInt8(pos++)
    const i32 = () => { pos += 4; return buf.readInt32BE(pos - 4) }
    const str = () => {
        const length = buf.readUInt16BE(pos)
        pos += 2 + length
        return buf.toString('utf8', pos - length, pos)
    }
    const skip = type => {
        if(FIXED_SIZE[type]) {
            pos += FIXED_SIZE[type]
        } else if(ARRAY_ITEM_SIZE[type]) {
            const count = i32()
            pos += count * ARRAY_ITEM_SIZE[type]
        } else if(type === 8) {
            str()
        } else if(type === 9) {
            const itemType = u8(), count = i32()
            for(let i=0; i<count; i++) skip(itemType)
        } else if(type === 10) {
            for(let t = u8(); t !== 0; t = u8()) {
                str()
                skip(t)
            }
        } else {
            throw new Error(`Unknown NBT tag ${type}`)
        }
    }

    if(u8() !== 10) throw new Error('Not an NBT file')
    str()
    for(let type = u8(); type !== 0; type = u8()) {
        if(str() !== 'servers' || type !== 9) {
            skip(type)
            continue
        }
        if(u8() !== 10) return buf // An empty list has no entry type.
        const countAt = pos
        const count = i32()
        const kept = []
        for(let i=0; i<count; i++) {
            const start = pos
            let ip = ''
            for(let t = u8(); t !== 0; t = u8()) {
                if(str() === 'ip' && t === 8) ip = str()
                else skip(t)
            }
            if(!PLAYCLAN_ADDRESS.test(ip.trim())) kept.push(buf.subarray(start, pos))
        }
        if(kept.length === count) return buf
        const newCount = Buffer.alloc(4)
        newCount.writeInt32BE(kept.length)
        return Buffer.concat([buf.subarray(0, countAt), newCount, ...kept, buf.subarray(pos)])
    }
    return buf
}

/**
 * Remove the PlayClan servers from a game folder's server list, if it has one.
 *
 * @param {string} gameDir The path to the server instance directory.
 */
exports.removePlayClanServers = function(gameDir){
    const file = path.join(gameDir, 'servers.dat')
    if(!fs.existsSync(file)) return
    const before = fs.readFileSync(file)
    const after = withoutPlayClanServers(before)
    if(after !== before) {
        // Write beside the file first, so a failed write cannot damage the player's list.
        fs.writeFileSync(`${file}.tmp`, after)
        fs.renameSync(`${file}.tmp`, file)
    }
}
