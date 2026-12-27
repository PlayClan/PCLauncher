/**
 * Script for the skin and cape of the selected Microsoft account, on the Account tab
 * of settings.ejs.
 */
const Skins = require('./assets/js/skins')

const skinPanel = document.getElementById('skinPanel')
// Counts redraws, so a slow one never writes over a newer one.
let skinRound = 0
// The skin being worn, and the one shown before it is put on: { data, image, model, id }.
let wornSkin = null
let triedSkin = null

const skinText = (key, values) => Lang.queryJS(`skin.${key}`, values)

// Where each body part lies on a 64x64 skin, as [x, y] seen from the front and the back, then its layer above.
// A slim arm is one pixel narrower, which also moves its back.
const SKIN_PARTS = slim => {
    const arm = slim ? 3 : 4
    return [
        { size: [8, 8], at: [4, 0], front: [8, 8], back: [24, 8], over: [32, 0] },
        { size: [8, 12], at: [4, 8], front: [20, 20], back: [32, 20], over: [0, 16] },
        { size: [arm, 12], at: [4 - arm, 8], front: [44, 20], back: [48 + arm, 20], over: [0, 16] },
        { size: [arm, 12], at: [12, 8], front: [36, 52], back: [40 + arm, 52], over: [16, 0], old: [44, 20, 48 + arm] },
        { size: [4, 12], at: [4, 20], front: [4, 20], back: [12, 20], over: [0, 16] },
        { size: [4, 12], at: [8, 20], front: [20, 52], back: [28, 52], over: [-16, 0], old: [4, 20, 12] }
    ]
}

function drawSkin(canvas, { image, model, hasHat }, fromBack = false){
    canvas.width = 16
    canvas.height = 32
    const context = canvas.getContext('2d')
    // Skins from before 2014 have no left arm and leg of their own, the right ones are mirrored.
    const old = image.height === 32
    SKIN_PARTS(model === 'slim').forEach((part, index) => {
        const [width, height] = part.size
        const x = fromBack ? 16 - part.at[0] - width : part.at[0]
        const copy = (fromX, fromY, mirrored) => {
            context.save()
            context.translate(mirrored ? x + width : x, part.at[1])
            if(mirrored) context.scale(-1, 1)
            context.drawImage(image, fromX, fromY, width, height, 0, 0, width, height)
            context.restore()
        }
        if(old && part.old) return copy(fromBack ? part.old[2] : part.old[0], part.old[1], true)
        const [fromX, fromY] = fromBack ? part.back : part.front
        copy(fromX, fromY)
        // Of the upper layer, old skins only have the hat.
        if(old ? index === 0 && hasHat : true) copy(fromX + part.over[0], fromY + part.over[1])
    })
}

/** What the see-through pixels of a skin tell about it. */
function readLook(image){
    const context = new OffscreenCanvas(64, 64).getContext('2d')
    context.drawImage(image, 0, 0)
    const opacity = (...area) => context.getImageData(...area).data.filter((_value, index) => index % 4 === 3)
    return {
        // Slim skins leave the last columns of the arm empty.
        model: image.height === 64 && opacity(54, 20, 2, 12).every(value => value === 0) ? 'slim' : 'classic',
        // Old skins often fill the hat area with one solid colour, and the game leaves such a hat out.
        hasHat: opacity(32, 0, 32, 16).some(value => value < 128)
    }
}

async function openSkin(file, model, id){
    const data = await Skins.readSkin(file)
    const image = await createImageBitmap(new Blob([data])).catch(() => { throw Object.assign(new Error('Not an image.'), { reason: 'notSkin' }) })
    const look = readLook(image)
    return { data, image, id, model: model ?? look.model, hasHat: look.hasHat }
}

const isWorn = skin => wornSkin && skin.id === wornSkin.id && skin.model === wornSkin.model

/** Shows a skin on the model without putting it on. */
function trySkin(skin){
    triedSkin = isWorn(skin) ? null : skin
    drawTried()
}

function drawTried(){
    const shown = triedSkin ?? wornSkin
    for(const [id, fromBack] of [['skinFront', false], ['skinBack', true]]){
        const canvas = document.getElementById(id)
        canvas.hidden = !shown
        if(shown) drawSkin(canvas, shown, fromBack)
    }
    for(const button of document.querySelectorAll('#skinModels button')){
        button.setAttribute('aria-pressed', String(shown?.model === button.value))
        button.disabled = !shown
    }
    document.getElementById('skinApply').hidden = document.getElementById('skinCancel').hidden = !triedSkin
    document.getElementById('skinChoose').hidden = document.getElementById('skinReset').hidden = !!triedSkin
    document.getElementById('skinStatus').textContent = triedSkin ? skinText('trying') : ''
}

function pictureButton(label, pressed, onclick){
    const canvas = el('canvas')
    const button = el('button', { className: 'skinPicture', title: label, onclick }, canvas)
    button.setAttribute('aria-label', label)
    button.setAttribute('aria-pressed', String(pressed))
    return { button, canvas }
}

function drawCapes(capes){
    const list = document.getElementById('skinCapes')
    const none = el('button', { className: 'skinPicture skinNoCape', textContent: Lang.queryJS('settings.noCape'), onclick: () => wearCape(null) })
    none.setAttribute('aria-pressed', String(!capes.some(cape => cape.state === 'ACTIVE')))
    list.replaceChildren(none, ...capes.map(cape => {
        const { button, canvas } = pictureButton(cape.alias, cape.state === 'ACTIVE', () => wearCape(cape.id))
        canvas.width = 10
        canvas.height = 16
        const image = new Image()
        // The outer side of the cape. Larger capes keep the proportions.
        image.onload = () => canvas.getContext('2d').drawImage(image, image.width / 64, image.width / 64, image.width * 10 / 64, image.width / 4, 0, 0, 10, 16)
        const id = AuthManager.textureId(cape.url)
        if(id) image.src = `${Skins.TEXTURE_ENDPOINT}/${id}`
        return button
    }))
    document.getElementById('skinCapeRow').hidden = capes.length === 0
}

async function drawKeptSkins(round){
    const cards = []
    for(const { id, model, file } of await Skins.kept()){
        if(isWorn({ id, model })) continue
        // One broken file must not hide the others.
        const skin = await openSkin(file, model, id).catch(err => console.warn('Could not read a kept skin', file, err))
        if(!skin) continue
        const { button, canvas } = pictureButton(skinText('tryKept'), false, () => trySkin(skin))
        drawSkin(canvas, skin)
        const remove = el('button', { className: 'skinForget', title: skinText('forget'), textContent: '\u00d7', onclick: async () => {
            await shell.trashItem(file).catch(err => console.error('Could not remove the skin', err))
            if(triedSkin?.id === id && triedSkin.model === model) trySkin(wornSkin)
            await drawKeptSkins(++skinRound)
        } })
        remove.setAttribute('aria-label', skinText('forget'))
        cards.push(el('div', { className: 'skinKept' }, button, remove))
    }
    if(round !== skinRound) return
    document.getElementById('skinKept').replaceChildren(...cards)
    document.getElementById('skinKeptRow').hidden = cards.length === 0
}

/** Draws the panel for the selected account, from the profile that was last loaded. */
async function prepareSkin(){
    const round = ++skinRound
    const account = ConfigManager.getSelectedAccount()
    const profile = account?.type === 'microsoft' ? AuthManager.getProfile(account.uuid) : null
    skinPanel.hidden = account?.type !== 'microsoft'
    document.getElementById('skinBody').hidden = !profile
    const note = document.getElementById('skinNote')
    note.hidden = !!profile
    note.textContent = skinText(profile === undefined ? 'loading' : 'unavailable')
    if(!profile) return

    const skin = profile.skins?.find(({ state }) => state === 'ACTIVE')
    const worn = await Skins.keep(skin)
        .then(kept => kept && openSkin(kept.file, kept.model, kept.id))
        .catch(err => console.warn('Could not load the current skin', err))
    if(round !== skinRound) return
    wornSkin = worn ?? null
    triedSkin = null
    drawTried()
    drawCapes(profile.capes ?? [])
    await drawKeptSkins(round)
}

/** Runs one change, and shows it everywhere the player is seen in the launcher. */
async function changeSkin(task, done){
    const account = ConfigManager.getSelectedAccount()
    tellSettings(skinText('title'), skinText('changing'), { busy: true })
    try {
        await task()
    } catch(err) {
        console.error('Could not change the skin or cape', err)
        return tellSettings(skinText('title'), skinText(err.reason ?? 'offline'), { tone: 'error' })
    }
    toggleOverlay(false)
    updateSelectedAccount(account)
    const card = settingsCurrentMicrosoftAccounts.querySelector(`[uuid="${account.uuid}"]`)
    if(card){
        card.querySelector('.settingsAuthAccountImage').src = accountPicture(account)
        showAccountDetails(card, account.details)
    }
    await prepareSkin()
    document.getElementById('skinStatus').textContent = skinText(done)
}

const wearCape = id => changeSkin(() => Skins.wearCape(id), 'capeDone')

document.getElementById('skinChoose').onclick = async () => {
    const { filePaths: [file] } = await remote.dialog.showOpenDialog(remote.getCurrentWindow(), {
        properties: ['openFile'],
        filters: [{ name: 'PNG', extensions: ['png'] }]
    })
    if(!file) return
    try {
        trySkin(await openSkin(file))
    } catch(err) {
        console.warn('Could not open the skin', err)
        tellSettings(skinText('title'), skinText('notSkin'), { tone: 'warning', detail: path.basename(file) })
    }
}
for(const button of document.querySelectorAll('#skinModels button')){
    button.onclick = () => trySkin({ ...(triedSkin ?? wornSkin), model: button.value })
}
document.getElementById('skinCancel').onclick = () => trySkin(wornSkin)
document.getElementById('skinApply').onclick = () => {
    const { data, model } = triedSkin
    return changeSkin(() => Skins.upload(data, model), 'done')
}
document.getElementById('skinReset').onclick = () => {
    setOverlayContent(skinText('resetTitle'), wornSkin ? skinText('resetContent') : '', skinText('reset'), Lang.queryJS('landing.cancel'))
    setOverlayExtras({ tone: 'info' })
    setOverlayHandler(() => changeSkin(Skins.reset, 'done'))
    setDismissHandler(null)
    toggleOverlay(true, true)
}
