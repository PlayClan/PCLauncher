/* global window */
/**
 * A Minecraft player with a skin and cape, in 3D, that can be turned with the mouse or the arrow keys.
 * https://minecraft.wiki/w/Skin#Skin_files
 */

const WIDTH = 200
const HEIGHT = 300
const DISTANCE = 78
// 1 / tan of half the angle of view, which is 30 degrees.
const ZOOM = 3.73
const TURN_MS = 450
const START = { yaw: 0.5, pitch: 0.2 }
const MAX_PITCH = 0.7

// The corners of each side of a box, from the top left one of its picture clockwise. Then where that picture lies
// on the sheet, for a box of that width, height and depth. Then how bright the side is.
const SIDES = [
    [[[-1, 1, 1], [1, 1, 1], [1, -1, 1], [-1, -1, 1]], (w, h, d) => [d, d, w, h], 1],
    [[[1, 1, -1], [-1, 1, -1], [-1, -1, -1], [1, -1, -1]], (w, h, d) => [2 * d + w, d, w, h], 1],
    [[[-1, 1, -1], [-1, 1, 1], [-1, -1, 1], [-1, -1, -1]], (w, h, d) => [0, d, d, h], 0.8],
    [[[1, 1, 1], [1, 1, -1], [1, -1, -1], [1, -1, 1]], (w, h, d) => [d + w, d, d, h], 0.8],
    [[[-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]], (w, h, d) => [d, 0, w, d], 1],
    [[[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], (w, h, d) => [d + w, 0, w, d], 0.6]
]

/** The triangles of a box, six numbers for each corner: place, spot on the sheet, brightness. */
function box({ size, at, uv, sheet = 64, grow = 0, swing = 0, pivot = [0, 0], backwards = false }){
    return SIDES.flatMap(([corners, tile, light]) => {
        const [u, v, w, h] = tile(...size)
        const spots = [[u, v], [u + w, v], [u + w, v + h], [u, v + h]]
        const made = corners.map((corner, i) => {
            const [x, y, z] = corner.map((side, axis) => side * (size[axis] / 2 + grow) * (backwards && axis !== 1 ? -1 : 1) + at[axis])
            const [up, out] = [y - pivot[0], z - pivot[1]]
            return [
                x, pivot[0] + up * Math.cos(swing) - out * Math.sin(swing), pivot[1] + up * Math.sin(swing) + out * Math.cos(swing),
                (uv[0] + spots[i][0]) / 64, (uv[1] + spots[i][1]) / sheet, light
            ]
        })
        return [0, 1, 2, 0, 2, 3].flatMap(i => made[i])
    })
}

/** The player's boxes: the skin, the layer over it, and the cape. The feet are at 0, the top of the head at 32. */
function build(slim){
    const arm = slim ? 3 : 4
    const shoulder = [22, 0]
    const hip = [12, 0]
    const parts = [
        { size: [8, 8, 8], at: [0, 28, 0], uv: [0, 0], over: [32, 0], grow: 0.5 },
        { size: [8, 12, 4], at: [0, 18, 0], uv: [16, 16], over: [16, 32] },
        { size: [arm, 12, 4], at: [-4 - arm / 2, 18, 0], uv: [40, 16], over: [40, 32], swing: 0.2, pivot: shoulder },
        { size: [arm, 12, 4], at: [4 + arm / 2, 18, 0], uv: [32, 48], over: [48, 48], swing: -0.2, pivot: shoulder },
        { size: [4, 12, 4], at: [-2, 6, 0], uv: [0, 16], over: [0, 32], swing: -0.2, pivot: hip },
        { size: [4, 12, 4], at: [2, 6, 0], uv: [16, 48], over: [0, 48], swing: 0.2, pivot: hip }
    ]
    return {
        skin: parts.flatMap(part => box({ ...part, grow: 0 })),
        over: parts.flatMap(part => box({ grow: 0.25, ...part, uv: part.over })),
        // Its front hangs on the player's back.
        cape: box({ size: [10, 16, 1], at: [0, 16, -2.9], uv: [0, 0], sheet: 32, swing: 0.15, pivot: [24, -2.4], backwards: true })
    }
}

const VERTEX = `#version 300 es
in vec3 place; in vec2 spot; in float light;
uniform vec2 turn;
centroid out vec2 at; out float shade;
void main(){
    vec3 p = place - vec3(0, 16, 0);
    p = vec3(p.x * cos(turn.x) + p.z * sin(turn.x), p.y, p.z * cos(turn.x) - p.x * sin(turn.x));
    p = vec3(p.x, p.y * cos(turn.y) - p.z * sin(turn.y), p.y * sin(turn.y) + p.z * cos(turn.y));
    float away = ${DISTANCE}.0 - p.z;
    // Only what lies between 20 and 200 away is drawn.
    gl_Position = vec4(p.x * ${ZOOM} * ${HEIGHT}.0 / ${WIDTH}.0, p.y * ${ZOOM}, away * 220.0 / 180.0 - 8000.0 / 180.0, away);
    at = spot; shade = light;
}`
const FRAGMENT = `#version 300 es
precision mediump float;
centroid in vec2 at; in float shade;
uniform sampler2D image; uniform bool solid;
out vec4 color;
void main(){
    vec4 pixel = texture(image, at);
    float alpha = solid ? 1.0 : pixel.a;
    if(alpha < 0.05) discard;
    color = vec4(pixel.rgb * shade, alpha);
}`

/**
 * @param {HTMLCanvasElement} canvas
 * @returns {{show: Function, turnAround: Function, face: Function}|null} Null when this computer draws no 3D.
 */
function createSkinView(canvas){
    canvas.width = WIDTH * 2
    canvas.height = HEIGHT * 2
    const gl = canvas.getContext('webgl2', { antialias: true })
    if(!gl) return null

    let shown = null
    let layers = []
    let yaw = START.yaw
    let pitch = START.pitch
    let turning = 0
    // Where a turn ends, so another one can start before that.
    let goal = yaw
    let pointer = null
    let program

    function setUp(){
        program = gl.createProgram()
        for(const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]){
            const shader = gl.createShader(type)
            gl.shaderSource(shader, source)
            gl.compileShader(shader)
            gl.attachShader(program, shader)
        }
        gl.linkProgram(program)
        gl.useProgram(program)
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
        for(const [name, size, start] of [['place', 3, 0], ['spot', 2, 3], ['light', 1, 5]]){
            const place = gl.getAttribLocation(program, name)
            gl.enableVertexAttribArray(place)
            gl.vertexAttribPointer(place, size, gl.FLOAT, false, 24, start * 4)
        }
        gl.enable(gl.DEPTH_TEST)
        gl.enable(gl.BLEND)
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
        for(const unit of [0, 1]){
            gl.activeTexture(gl.TEXTURE0 + unit)
            gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
            for(const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, name, gl.NEAREST)
            for(const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, name, gl.CLAMP_TO_EDGE)
        }
    }

    function draw(){
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
        gl.uniform2f(gl.getUniformLocation(program, 'turn'), yaw, pitch)
        for(const { start, count, unit, solid } of layers){
            gl.uniform1i(gl.getUniformLocation(program, 'image'), unit)
            gl.uniform1i(gl.getUniformLocation(program, 'solid'), solid)
            gl.drawArrays(gl.TRIANGLES, start, count)
        }
    }

    /**
     * @param {HTMLCanvasElement} skin A 64x64 one.
     * @param {boolean} slim
     * @param {HTMLCanvasElement|null} cape
     */
    function show(skin, slim, cape){
        shown = [skin, slim, cape]
        const boxes = build(slim)
        const upload = (unit, image) => {
            gl.activeTexture(gl.TEXTURE0 + unit)
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
        }
        upload(0, skin)
        if(cape) upload(1, cape)
        // The upper layer can be see-through, so it comes last.
        const drawn = [[boxes.skin, 0, true], cape && [boxes.cape, 1, false], [boxes.over, 0, false]].filter(Boolean)
        let start = 0
        layers = drawn.map(([points, unit, solid]) => {
            const layer = { start, count: points.length / 6, unit, solid }
            start += layer.count
            return layer
        })
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(drawn.flatMap(([points]) => points)), gl.STATIC_DRAW)
        draw()
    }

    function turnAround(){
        window.cancelAnimationFrame(turning)
        goal += Math.PI
        const target = goal
        const from = yaw
        const began = performance.now()
        const length = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : TURN_MS
        const step = now => {
            const part = length ? Math.min(1, Math.max(0, now - began) / length) : 1
            yaw = from + (target - from) * part * part * (3 - 2 * part)
            draw()
            if(part < 1) turning = window.requestAnimationFrame(step)
        }
        step(began)
    }

    canvas.onpointerdown = e => {
        if(e.button !== 0) return
        window.cancelAnimationFrame(turning)
        pointer = [e.clientX, e.clientY]
        canvas.setPointerCapture(e.pointerId)
    }
    canvas.onpointermove = e => {
        if(!canvas.hasPointerCapture(e.pointerId)) return
        goal = yaw += (e.clientX - pointer[0]) * 0.012
        pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, pitch + (e.clientY - pointer[1]) * 0.008))
        pointer = [e.clientX, e.clientY]
        draw()
    }
    canvas.onkeydown = e => {
        const by = { ArrowLeft: -0.4, ArrowRight: 0.4 }[e.key]
        if(!by) return
        e.preventDefault()
        window.cancelAnimationFrame(turning)
        goal = yaw += by
        draw()
    }
    // The graphics driver can restart, and everything it held is gone then.
    canvas.addEventListener('webglcontextlost', e => e.preventDefault())
    canvas.addEventListener('webglcontextrestored', () => {
        setUp()
        if(shown) show(...shown)
    })

    setUp()
    return {
        show,
        turnAround,
        face: back => Math.cos(goal) < 0 !== back && turnAround()
    }
}

module.exports = { build, createSkinView }
