/**
 * Script for the Screenshots tab of settings.ejs and the viewer over it.
 */
const { pathToFileURL } = require('url')

const THUMBNAIL_WIDTH = 360

const galleryList = document.getElementById('galleryList')
const viewer = document.getElementById('screenshotViewer')

// What the tab shows: { file, name, at, version }, newest first.
let gallery = []
let galleryRound = 0
let galleryAll = false
let viewed = 0

const galleryText = (key, values) => Lang.queryJS(`gallery.${key}`, values)
const shotDate = at => new Date(at).toLocaleString(ConfigManager.getLanguage().replace('_', '-'), { dateStyle: 'medium', timeStyle: 'short' })

// Screenshots can be huge, so only those in sight are read, one after another, and kept small.
let thumbnailQueue = Promise.resolve()
const thumbnails = new IntersectionObserver(entries => {
    for(const { target: canvas, isIntersecting } of entries){
        if(!isIntersecting) continue
        thumbnails.unobserve(canvas)
        thumbnailQueue = thumbnailQueue.then(() => drawThumbnail(canvas)).catch(err => {
            console.warn('Could not read a screenshot', canvas.dataset.file, err)
            canvas.closest('button').dataset.broken = ''
        })
    }
}, { rootMargin: '300px' })

async function drawThumbnail(canvas){
    // The list was drawn again while this one waited.
    if(!canvas.isConnected) return
    const blob = new Blob([await fs.promises.readFile(canvas.dataset.file)])
    const image = await createImageBitmap(blob, { resizeWidth: THUMBNAIL_WIDTH, resizeQuality: 'medium' })
    canvas.width = image.width
    canvas.height = image.height
    canvas.getContext('2d').drawImage(image, 0, 0)
    image.close()
}

async function prepareGallery(){
    const round = ++galleryRound
    const selected = ConfigManager.getSelectedServer()
    if(!selected) return
    const distro = await DistroAPI.getDistribution()
    const nameOf = id => distro.getServerById(id)?.rawServer.name ?? id
    const root = ConfigManager.getInstanceDirectory()
    const ids = galleryAll ? await fs.promises.readdir(root).catch(() => []) : [selected]
    const found = await Promise.all(ids.map(async id => (await DropinModUtil.listScreenshots(path.join(root, id)).catch(err => {
        console.warn('Could not list the screenshots of', id, err)
        return []
    })).map(shot => ({ ...shot, version: nameOf(id) }))))
    if(round !== galleryRound) return

    const shown = viewer.hidden ? null : gallery[viewed].file
    gallery = found.flat().sort((a, b) => b.at - a.at)
    document.getElementById('galleryThis').textContent = nameOf(selected)
    document.getElementById('galleryThis').setAttribute('aria-pressed', String(!galleryAll))
    document.getElementById('galleryAll').setAttribute('aria-pressed', String(galleryAll))
    document.getElementById('galleryStatus').textContent = gallery.length === 0 ? galleryText('empty') : galleryText('count', { count: gallery.length })
    thumbnails.disconnect()
    galleryList.replaceChildren(...gallery.map((shot, index) => {
        const canvas = el('canvas')
        canvas.dataset.file = shot.file
        const card = el('button', { className: 'galleryCard', title: shot.name, onclick: () => openViewer(index) },
            canvas,
            el('span', { textContent: shotDate(shot.at) }),
            galleryAll && el('small', { textContent: shot.version })
        )
        thumbnails.observe(canvas)
        return card
    }))
    if(!shown) return
    // The open picture may have a new place, or be gone.
    viewed = gallery.findIndex(shot => shot.file === shown)
    if(viewed === -1) closeViewer()
    else showViewed()
}

function openViewer(index){
    viewed = index
    viewer.hidden = false
    // Nothing behind the viewer can be reached with the keyboard.
    document.getElementById('settingsContainer').inert = true
    showViewed()
    document.getElementById('viewerClose').focus()
}

function closeViewer(){
    viewer.hidden = true
    document.getElementById('viewerImage').removeAttribute('src')
    document.getElementById('settingsContainer').inert = false
    galleryList.children[viewed]?.focus()
}

function showViewed(){
    const shot = gallery[viewed]
    document.getElementById('viewerImage').src = pathToFileURL(shot.file).href
    document.getElementById('viewerImage').alt = shot.name
    document.getElementById('viewerTitle').textContent = `${shotDate(shot.at)} \u00b7 ${shot.version}`
    document.getElementById('viewerStatus').textContent = `${viewed + 1} / ${gallery.length}`
    document.getElementById('viewerPrevious').disabled = viewed === 0
    document.getElementById('viewerNext').disabled = viewed === gallery.length - 1
}

function stepViewer(by){
    if(!gallery[viewed + by]) return
    viewed += by
    showViewed()
}

async function deleteViewed(){
    const shot = gallery[viewed]
    try {
        await shell.trashItem(shot.file)
    } catch(err) {
        console.error('Could not delete the screenshot', err)
        // One removed outside the launcher only has to leave the list.
        if(fs.existsSync(shot.file)) return document.getElementById('viewerStatus').textContent = galleryText('deleteFailed')
    }
    // The player may have moved on, or the tab may have been drawn again.
    const index = gallery.indexOf(shot)
    if(index === -1) return
    gallery.splice(index, 1)
    galleryList.children[index].remove()
    Array.from(galleryList.children).forEach((card, at) => card.onclick = () => openViewer(at))
    document.getElementById('galleryStatus').textContent = gallery.length === 0 ? galleryText('empty') : galleryText('count', { count: gallery.length })
    if(viewed > index || viewed === gallery.length) viewed = Math.max(0, viewed - 1)
    if(gallery.length === 0) closeViewer()
    else showViewed()
}

document.getElementById('viewerPrevious').onclick = () => stepViewer(-1)
document.getElementById('viewerNext').onclick = () => stepViewer(1)
document.getElementById('viewerClose').onclick = closeViewer
document.getElementById('viewerDelete').onclick = deleteViewed
document.getElementById('viewerShow').onclick = () => shell.showItemInFolder(gallery[viewed].file)
document.getElementById('viewerCopy').onclick = async () => {
    let result = 'copied'
    try {
        const image = await createImageBitmap(new Blob([await fs.promises.readFile(gallery[viewed].file)]))
        const canvas = new OffscreenCanvas(image.width, image.height)
        canvas.getContext('2d').drawImage(image, 0, 0)
        // The clipboard takes no other kind of image.
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': await canvas.convertToBlob() })])
    } catch(err) {
        console.error('Could not copy the screenshot', err)
        result = 'copyFailed'
    }
    document.getElementById('viewerStatus').textContent = galleryText(result)
}
viewer.onclick = e => {
    if(e.target === viewer) closeViewer()
}
document.addEventListener('keydown', e => {
    if(viewer.hidden) return
    const act = { Escape: closeViewer, ArrowLeft: () => stepViewer(-1), ArrowRight: () => stepViewer(1), Delete: deleteViewed }[e.key]
    if(!act) return
    e.preventDefault()
    act()
})

for(const [id, all] of [['galleryThis', false], ['galleryAll', true]]){
    document.getElementById(id).onclick = () => {
        galleryAll = all
        prepareGallery()
    }
}
// New ones may have been taken since the settings were opened.
document.getElementById('settingsNavScreenshots').addEventListener('click', prepareGallery)
