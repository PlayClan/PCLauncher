// The 3D player reads every body part from its own place on the skin. Run with: node scripts/check-skinview.js
const assert = require('assert')
const { build } = require('../app/assets/js/skinview')

/** Each side of the boxes as { place: middle of the side, spot: its [left, top, right, bottom] on a sheet of that height }. */
const sides = (points, height = 64) => Array.from({ length: points.length / 36 }, (_, side) => {
    const corners = Array.from({ length: 6 }, (_corner, i) => points.slice(side * 36 + i * 6, side * 36 + i * 6 + 6))
    const range = (axis, size) => [Math.min, Math.max].map(pick => Math.round(pick(...corners.map(c => c[axis])) * size))
    const [left, right] = range(3, 64)
    const [top, bottom] = range(4, height)
    return { place: [0, 1, 2].map(axis => corners.reduce((sum, c) => sum + c[axis], 0) / 6), spot: [left, top, right, bottom], corners }
})
const spots = (list, first) => list.slice(first, first + 2).map(({ spot }) => spot)

for(const [slim, arm] of [[false, 4], [true, 3]]){
    const { skin, over, cape } = build(slim)
    const [body, layer] = [sides(skin), sides(over)]
    assert.strictEqual(body.length, 36)
    // The front and back of the head, the body and the right arm.
    assert.deepStrictEqual(spots(body, 0), [[8, 8, 16, 16], [24, 8, 32, 16]])
    assert.deepStrictEqual(spots(body, 6), [[20, 20, 28, 32], [32, 20, 40, 32]])
    assert.deepStrictEqual(spots(body, 12), [[44, 20, 44 + arm, 32], [48 + arm, 20, 48 + 2 * arm, 32]])
    assert.deepStrictEqual(spots(body, 18), [[36, 52, 36 + arm, 64], [40 + arm, 52, 40 + 2 * arm, 64]])
    assert.deepStrictEqual(spots(layer, 0), [[40, 8, 48, 16], [56, 8, 64, 16]])
    // The player looks towards the viewer, and the right arm is on the viewer's left.
    assert(body[0].place[2] > 0 && body[1].place[2] < 0)
    assert(body[12].place[0] < 0 && body[18].place[0] > 0)
    // Seen from outside, a picture is never mirrored: its left edge is on the viewer's left.
    assert(body[0].corners[0][0] < body[0].corners[1][0] && body[1].corners[0][0] > body[1].corners[1][0])
    // The outer side of a cape is the front of its box, and hangs behind the back.
    const [outer, inner] = sides(cape, 32)
    assert.deepStrictEqual(outer.spot, [1, 1, 11, 17])
    assert(outer.place[2] < inner.place[2] && inner.place[2] < -2)
}
console.log('Skin view checks passed.')
