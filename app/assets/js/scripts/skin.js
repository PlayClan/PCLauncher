/**
 * Script for the skin and cape of the selected Microsoft account, on the Account tab
 * of settings.ejs.
 */
const Skins = require('./assets/js/skins')
const { createSkinView } = require('./assets/js/skinview')

const skinPanel = document.getElementById('skinPanel')
// Counts redraws, so a slow one never writes over a newer one.
let skinRound = 0
// Whose skin the panel shows, by uuid.
let skinOwner = null
let capes = []
// The pictures of capes by texture id.
const capePictures = new Map()
// The earlier skins on show, as { skin, button }.
let keptSkins = []

// What the account wears at Minecraft, and what the player changed since. A skin is { data, texture, model, id },
// a cape is its id, or null for none. Nothing in the draft reaches Minecraft before it is saved.
let worn = { skin: null, cape: null }
let draft = {}
let isSavingSkin = false

const skinText = (key, values) => Lang.queryJS(`skin.${key}`, values)

const sameSkin = (one, other) => !!one && !!other && one.id === other.id && one.model === other.model
const isWorn = (part, value) => part === 'skin' ? sameSkin(value, worn.skin) : value === worn[part]
const unsavedParts = () => Object.keys(draft).filter(part => !isWorn(part, draft[part]))

/** Shows a skin or cape on the model without putting it on. */
function tryOn(part, value){
    draft[part] = value
    document.getElementById('skinStatus').textContent = ''
    drawLook()
}

function discardSkin(){
    draft = {}
    drawLook()
}

// Where each body part lies on a 64x64 skin, as [x, y] seen from the front and the back, then its layer above.
// A slim arm is one pixel narrower, which also moves its back.
const SKIN_PARTS = slim => {
    const arm = slim ? 3 : 4
    return [
        { size: [8, 8], at: [4, 0], front: [8, 8], back: [24, 8], over: [32, 0] },
        { size: [8, 12], at: [4, 8], front: [20, 20], back: [32, 20], over: [0, 16] },
        { size: [arm, 12], at: [4 - arm, 8], front: [44, 20], back: [48 + arm, 20], over: [0, 16] },
        { size: [arm, 12], at: [12, 8], front: [36, 52], back: [40 + arm, 52], over: [16, 0] },
        { size: [4, 12], at: [4, 20], front: [4, 20], back: [12, 20], over: [0, 16] },
        { size: [4, 12], at: [8, 20], front: [20, 52], back: [28, 52], over: [-16, 0] }
    ]
}

/** Draws a skin flat, for the small pictures. */
function drawSkin(canvas, { texture, model }, fromBack = false){
    canvas.width = 16
    canvas.height = 32
    const context = canvas.getContext('2d')
    for(const part of SKIN_PARTS(model === 'slim')){
        const [width, height] = part.size
        const x = fromBack ? 16 - part.at[0] - width : part.at[0]
        const [fromX, fromY] = fromBack ? part.back : part.front
        for(const [overX, overY] of [[0, 0], part.over]){
            context.drawImage(texture, fromX + overX, fromY + overY, width, height, x, part.at[1], width, height)
        }
    }
}

// Without 3D graphics the model is flat, and shows either its front or its back.
const flatView = canvas => {
    let shown = null
    let fromBack = false
    const draw = back => {
        fromBack = back
        if(shown) drawSkin(canvas, shown, fromBack)
    }
    return {
        show: (texture, slim) => {
            shown = { texture, model: slim ? 'slim' : 'classic' }
            draw(fromBack)
        },
        turnAround: () => draw(!fromBack),
        face: draw
    }
}
const skinView = createSkinView(document.getElementById('skinModel')) ?? flatView(document.getElementById('skinModel'))

/** Puts any skin on a 64x64 sheet as the game does, and tells how wide its arms are. */
function readLook(image){
    const texture = Object.assign(document.createElement('canvas'), { width: 64, height: 64 })
    const context = texture.getContext('2d', { willReadFrequently: true })
    context.drawImage(image, 0, 0)
    const opacity = (...area) => context.getImageData(...area).data.filter((_value, index) => index % 4 === 3)
    if(image.height === 64){
        // Slim skins leave the last columns of the arm empty.
        return { texture, model: opacity(54, 20, 2, 12).every(value => value === 0) ? 'slim' : 'classic' }
    }
    // Skins from before 2014 often fill the hat area with one solid colour, and the game leaves such a hat out.
    if(opacity(32, 0, 32, 16).every(value => value >= 128)) context.clearRect(32, 0, 32, 16)
    // They have no left arm and leg of their own, the right ones are mirrored. That also swaps the two outer sides.
    for(const [fromX, toX] of [[0, 16], [40, 32]]){
        for(const [x, y, height, onto] of [[4, 0, 4, 4], [8, 0, 4, 8], [0, 4, 12, 8], [4, 4, 12, 4], [8, 4, 12, 0], [12, 4, 12, 12]]){
            context.save()
            context.translate(toX + onto + 4, 48 + y)
            context.scale(-1, 1)
            context.drawImage(image, fromX + x, 16 + y, 4, height, 0, 0, 4, height)
            context.restore()
        }
    }
    return { texture, model: 'classic' }
}

const openSkin = async (file, model, id) => skinFrom(await Skins.readSkin(file), model, id)

async function skinFrom(data, model, id){
    const image = await createImageBitmap(new Blob([data])).catch(() => { throw Object.assign(new Error('Not an image.'), { reason: 'notSkin' }) })
    const look = readLook(image)
    return { data, id, texture: look.texture, model: model ?? look.model }
}

// Stands in for the default skin when no downloaded version holds it.
const greySkin = { isDefault: true, model: null, texture: Object.assign(document.createElement('canvas'), { width: 64, height: 64 }) }
{
    const context = greySkin.texture.getContext('2d')
    context.fillStyle = '#8c8c8c'
    for(const area of [[0, 0, 32, 16], [0, 16, 56, 16], [16, 48, 32, 16]]) context.fillRect(...area)
}

/** Draws the model and everything that says what is picked. */
function drawLook(){
    const { skin, cape } = { ...worn, ...draft }
    const unsaved = unsavedParts()
    document.getElementById('skinModel').hidden = document.getElementById('skinTurn').hidden = !skin
    if(skin) skinView.show(skin.texture, skin.model === 'slim', capePictures.get(capes.find(({ id }) => id === cape)?.texture) ?? null)
    for(const button of document.querySelectorAll('#skinModels button')){
        button.setAttribute('aria-pressed', String(skin?.model === button.value))
        button.disabled = !skin || !!skin.isDefault
    }
    for(const button of document.querySelectorAll('#skinCapes button')) button.setAttribute('aria-pressed', String(button.value === (cape ?? '')))
    for(const { skin: kept, button } of keptSkins) button.setAttribute('aria-pressed', String(unsaved.includes('skin') && sameSkin(kept, skin)))
    document.getElementById('skinUnsaved').hidden = unsaved.length === 0
    document.getElementById('skinUnsavedText').textContent = skinText(skin === greySkin ? 'unsavedDefault' : 'unsaved')
}

function pictureButton(label, onclick){
    const canvas = el('canvas')
    const button = el('button', { className: 'skinPicture', title: label, onclick }, canvas)
    button.setAttribute('aria-label', label)
    return { button, canvas }
}

function drawCapes(){
    const none = el('button', { className: 'skinPicture skinNoCape', value: '', textContent: Lang.queryJS('settings.noCape'), onclick: () => tryOn('cape', null) })
    document.getElementById('skinCapes').replaceChildren(none, ...capes.map(({ id, alias, texture }) => {
        const { button, canvas } = pictureButton(alias, () => {
            tryOn('cape', id)
            skinView.face(true)
        })
        button.value = id
        canvas.width = 10
        canvas.height = 16
        const image = capePictures.get(texture)
        // The outer side of the cape. Larger capes keep the proportions.
        if(image) canvas.getContext('2d').drawImage(image, image.width / 64, image.width / 64, image.width * 10 / 64, image.width / 4, 0, 0, 10, 16)
        return button
    }))
    document.getElementById('skinCapeRow').hidden = capes.length === 0
}

async function loadCapePictures(round){
    await Promise.all(capes.map(async ({ texture }) => {
        if(!texture || capePictures.has(texture)) return
        try {
            const image = await createImageBitmap(new Blob([await Skins.texture(texture)]))
            const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
            canvas.getContext('2d').drawImage(image, 0, 0)
            capePictures.set(texture, canvas)
        } catch(err) {
            console.warn('Could not load the picture of a cape', err)
        }
    }))
    if(round !== skinRound) return
    drawCapes()
    drawLook()
}

async function drawKeptSkins(round){
    const cards = []
    const found = []
    for(const { id, model, file } of await Skins.kept()){
        if(isWorn('skin', { id, model })) continue
        // One broken file must not hide the others.
        const skin = await openSkin(file, model, id).catch(err => console.warn('Could not read a kept skin', file, err))
        if(!skin) continue
        const { button, canvas } = pictureButton(skinText('tryKept'), () => {
            tryOn('skin', skin)
            skinView.face(false)
        })
        drawSkin(canvas, skin)
        const remove = el('button', { className: 'skinForget', title: skinText('forget'), textContent: '\u00d7', onclick: async () => {
            await shell.trashItem(file).catch(err => console.error('Could not remove the skin', err))
            if(sameSkin(draft.skin, skin)) delete draft.skin
            await drawKeptSkins(++skinRound)
        } })
        remove.setAttribute('aria-label', skinText('forget'))
        cards.push(el('div', { className: 'skinKept' }, button, remove))
        found.push({ skin, button })
    }
    if(round !== skinRound) return
    keptSkins = found
    document.getElementById('skinKept').replaceChildren(...cards)
    document.getElementById('skinKeptRow').hidden = cards.length === 0
    drawLook()
}

/** Draws the panel for the selected account, from the profile that was last loaded. Unsaved changes stay. */
async function prepareSkin(){
    const round = ++skinRound
    const account = ConfigManager.getSelectedAccount()
    const profile = account?.type === 'microsoft' ? AuthManager.getProfile(account.uuid) : null
    if(skinOwner !== account?.uuid){
        skinOwner = account?.uuid
        worn = { skin: null, cape: null }
        draft = {}
        document.getElementById('skinStatus').textContent = ''
    }
    skinPanel.hidden = account?.type !== 'microsoft'
    document.getElementById('skinBody').hidden = !profile
    const note = document.getElementById('skinNote')
    note.hidden = !!profile
    note.textContent = skinText(profile === undefined ? 'loading' : 'unavailable')
    if(!profile) return

    const skin = profile.skins?.find(({ state }) => state === 'ACTIVE')
    const picture = await Skins.keep(skin)
        .then(kept => kept && openSkin(kept.file, kept.model, kept.id))
        .catch(err => console.warn('Could not load the current skin', err))
    if(round !== skinRound) return
    capes = (profile.capes ?? []).map(cape => ({ ...cape, texture: AuthManager.textureId(cape.url) }))
    worn = { skin: picture ?? null, cape: capes.find(({ state }) => state === 'ACTIVE')?.id ?? null }
    drawCapes()
    drawLook()
    loadCapePictures(round)
    await drawKeptSkins(round)
}

/**
 * Sends the unsaved changes to Minecraft, and shows them everywhere the player is seen in the launcher.
 *
 * @returns {Promise<boolean>} False when something could not be saved. Only that is still unsaved then.
 */
async function saveSkin(){
    const account = ConfigManager.getSelectedAccount()
    const send = {
        skin: ({ isDefault, data, model }) => isDefault ? Skins.reset() : Skins.upload(data, model),
        cape: id => Skins.wearCape(id)
    }
    let fault = null
    isSavingSkin = true
    tellSettings(skinText('title'), skinText('changing'), { busy: true })
    try {
        for(const part of unsavedParts()){
            await send[part](draft[part])
            delete draft[part]
        }
    } catch(err) {
        console.error('Could not change the skin or cape', err)
        fault = err
    }
    isSavingSkin = false
    updateSelectedAccount(account)
    const card = settingsCurrentMicrosoftAccounts.querySelector(`[uuid="${account.uuid}"]`)
    if(card){
        card.querySelector('.settingsAuthAccountImage').src = accountPicture(account)
        showAccountDetails(card, account.details)
    }
    await prepareSkin()
    if(fault){
        tellSettings(skinText('title'), skinText(fault.reason ?? 'offline'), { tone: 'error' })
        return false
    }
    toggleOverlay(false)
    document.getElementById('skinStatus').textContent = skinText('done')
    return true
}

/**
 * Asks what to do with unsaved changes before something that would lose them.
 *
 * @returns {Promise<boolean>} Whether to go on.
 */
async function leaveSkin(){
    if(unsavedParts().length === 0) return true
    const answer = await new Promise(resolve => {
        setOverlayContent(skinText('leaveTitle'), skinText('leaveContent'), skinText('leaveSave'), skinText('leaveStay'))
        setOverlayExtras({ tone: 'warning', other: { label: skinText('leaveDiscard'), run: () => resolve('discard') } })
        setOverlayHandler(() => resolve('save'))
        setDismissHandler(() => resolve('stay'))
        setOverlayReplacedHandler(() => resolve('replaced'))
        toggleOverlay(true, true)
    })
    if(answer === 'replaced') return false
    setOverlayReplacedHandler(null)
    if(answer === 'save') return saveSkin()
    toggleOverlay(false)
    if(answer === 'stay') return false
    discardSkin()
    return true
}

// Closing the launcher cannot wait for an answer, so it is stopped and done again after one.
window.addEventListener('beforeunload', async e => {
    if(unsavedParts().length === 0) return
    e.preventDefault()
    if(!isSavingSkin && await leaveSkin()) remote.getCurrentWindow().close()
})

document.getElementById('skinModel').title = skinText('turnHint')
document.getElementById('skinTurn').onclick = () => skinView.turnAround()
document.getElementById('skinChoose').onclick = async () => {
    const { filePaths: [file] } = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), {
        properties: ['openFile'],
        filters: [{ name: 'PNG', extensions: ['png'] }]
    })
    if(!file) return
    try {
        tryOn('skin', await openSkin(file))
        skinView.face(false)
    } catch(err) {
        console.warn('Could not open the skin', err)
        tellSettings(skinText('title'), skinText('notSkin'), { tone: 'warning', detail: path.basename(file) })
    }
}
for(const button of document.querySelectorAll('#skinModels button')){
    button.onclick = () => tryOn('skin', { ...(draft.skin ?? worn.skin), model: button.value })
}
document.getElementById('skinReset').onclick = async () => {
    const found = await Skins.defaultSkin(ConfigManager.getSelectedAccount().uuid)
    tryOn('skin', found ? { ...await skinFrom(found.data, found.model), isDefault: true } : greySkin)
    skinView.face(false)
}
document.getElementById('skinSave').onclick = saveSkin
document.getElementById('skinDiscard').onclick = discardSkin
