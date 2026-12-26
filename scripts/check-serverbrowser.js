/**
 * Checks for the server list: what is taken from the site's answer, and which version joins.
 * Run with: node scripts/check-serverbrowser.js
 */
const assert = require('assert')
const { Readable } = require('stream')
const { parseServers, parseFeatured, pickVersion, newest, fetchFrontPage, fetchDetails } = require('../app/assets/js/serverbrowser')

const entry = { name: '§a§lRazor', host: 'play.example.hu', port: 25565, status: 1, online_players: 3, max_players: 50,
    version: 'Paper 26.2', supported_versions: '1.20', modes: ['PVP'], supports_java: true, favicon_url: 'data:image/png;base64,AAAA' }

const parsed = parseServers({ data: [
    entry,
    // None of these may reach the game's arguments.
    { ...entry, host: '-Dfoo=bar' }, { ...entry, host: 'a b' }, { ...entry, host: 'x;y' }, { ...entry, host: undefined },
    { ...entry, port: 0 }, { ...entry, port: '25565' }, { ...entry, port: 70000 },
    { ...entry, supports_java: false },
    null
] })
assert.strictEqual(parsed.length, 1)
assert.strictEqual(parsed[0].name, 'Razor')
// A picture from another host is not loaded.
assert.strictEqual(parseServers({ data: [{ ...entry, favicon_url: 'https://elsewhere.example/x.png' }] })[0].icon, null)
assert.throws(() => parseServers({ error: 'no' }))

const installed = ['1.21.10', '26.2', '1.21.7', '26.1.2']
const pick = (version, minimum = '') => pickVersion({ version, minimum }, installed)
assert.strictEqual(newest(installed), '26.2', 'by number, not by text or order')
assert.strictEqual(pick('Velocity 1.7.2-26.3'), '26.2', 'the newest covered')
assert.strictEqual(pick('Velocity 1.7.2-1.21.11'), '1.21.10')
assert.strictEqual(pick('Paper 26.2', '1.20'), '26.2', 'the server\'s own version comes before its minimum')
assert.strictEqual(pick('Paper 26.3', '1.20'), '26.2', 'closest to a version that is not installed')
assert.strictEqual(pick('Paper 26.1'), '26.1.2', 'a patch of the named version')
assert.strictEqual(pick('1.21.4'), null)
assert.strictEqual(pick('Paper 1.16.5', '1.20'), null)
assert.strictEqual(pick('NEAL 1.21.8+'), '26.2')
assert.strictEqual(pick('Hamarosan!'), '26.2', 'no version named')

// The site sends votes as text, and links are what a server's owner typed.
const more = parseServers({ data: [{ ...entry, votes_count: '335', website_url: 'javascript:alert(1)', banner_url: 'https://elsewhere.example/b.gif',
    highlighted_events: [{ title: 'Later', start_time: '2027-01-02 10:00:00' }, { title: 'Sooner', start_time: '2026-12-19 11:00:00' }] }] })[0]
assert.strictEqual(more.votes, 335)
assert.strictEqual(more.website, null)
assert.strictEqual(more.banner, null)
assert.strictEqual(more.event.title, 'Sooner')
assert.strictEqual(parseFeatured({ data: [{ title: 'Xmas', server_id: 7, banner_url: 'https://mc-szerverek.hu/api/v1/servers/7/banner' }, { title: 'No server' }] }).length, 1)

const reply = (statusCode, body) => Object.assign(Readable.from([Buffer.from(body)]), { statusCode })
const site = routes => async url => {
    const found = Object.entries(routes).find(([path]) => url.endsWith(path))
    return found ? reply(200, JSON.stringify(found[1])) : reply(503, '')
}
;(async () => {
    const all = await fetchFrontPage('check', site({
        '/servers?limit=100': { data: [entry] },
        '/events/featured': { data: [{ title: 'Xmas', server_id: 7 }] },
        '/servers/free-highlights': { data: [{ ...entry, ends_at: '2026-12-26 18:15:09' }], meta: { slots_max: 4 } }
    }))
    assert.deepStrictEqual([all.servers.length, all.featured.length, all.highlights.length, all.slots], [1, 1, 1, 4])
    // The list alone is enough; without it there is nothing to show.
    const alone = await fetchFrontPage('check', site({ '/servers?limit=100': { data: [entry] } }))
    assert.deepStrictEqual([alone.servers.length, alone.featured, alone.highlights], [1, [], []])
    await assert.rejects(fetchFrontPage('check', site({})))
    await assert.rejects(fetchFrontPage('check', async () => reply(200, '<html>')))

    const details = await fetchDetails('check', 7, site({ '/servers/7': { data: { description: '<p>Hi</p>', discord_url: 'https://discord.gg/x', record_players: '18' } } }))
    assert.deepStrictEqual([details.discord, details.record, details.website], ['https://discord.gg/x', 18, null])
    console.log('Server list checks passed.')
})()
