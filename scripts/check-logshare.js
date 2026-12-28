// What a shared log may not hold, and what it has to keep. Run with: node scripts/check-logshare.js
const assert = require('assert')
const { Readable } = require('stream')

const LogShare = require('../app/assets/js/logshare')

const known = {
    words: ['Steve_99', '0123456789abcdef0123456789abcdef', 'Janes-PC.local', 'Janes-PC', null],
    folders: { '<home>': '/Users/jane', '<launcher>': '/Users/jane/Library/Application Support/.pclauncher' }
}
const clean = (text, about = known) => LogShare.clean(text, about)

for(const [line, expected] of [
    ['[Render thread/INFO]: Setting user: Steve_99', '[Render thread/INFO]: Setting user: ********'],
    ['[Render thread/INFO]: [System] [CHAT] <Bob> my number is 555', '[Render thread/INFO]: [System] [CHAT] ********'],
    ['Connecting to home.example.org, 25565', 'Connecting to ********'],
    ['args [--username, Steve_99, --version, 26.4.1, --uuid, 0123, --accessToken, abc.def, --quickPlaySingleplayer, My World]', 'args [--username, ********, --version, 26.4.1, --uuid, ********, --accessToken, ********, --quickPlaySingleplayer, ********]'],
    ['java -cp x --username Steve_99 --accessToken abc --width 854', 'java -cp x --username ******** --accessToken ******** --width 854'],
    ['(Session ID is token:abc:def)', '(Session ID is ********'],
    ['token eyJhbGciOi.eyJzdWIi.c2ln_-x end', 'token ******** end'],
    ['mail jane.doe+mc@mail.example.com now', 'mail ******** now'],
    ['UUID of player steve_99 is 01234567-89ab-cdef-0123-456789abcdef', 'UUID of player ******** is ********'],
    ['skin 0123456789abcdef0123456789abcdef', 'skin ********'],
    ['UnknownHostException: Janes-PC: nodename', 'UnknownHostException: ********: nodename'],
    ['/203.0.113.7:25565 lost, 2001:db8::7 too', '/********:25565 lost, ******** too'],
    ['/Users/jane/Library/Application Support/.pclauncher/instances/x', '<launcher>/instances/x'],
    ['file:/Users/jane/Library/Application%20Support/.pclauncher/a.jar!/b', 'file:<launcher>/a.jar!/b'],
    ['user.home=/Users/jane, os=mac', 'user.home=<home>, os=mac'],
    ['/Users/bob smith/mods/a.jar and /home/bob/x', '/Users/********/mods/a.jar and /home/********/x']
]) assert.strictEqual(clean(line), expected)

// A world opened to friends. Their names go everywhere, also where only the game's words are around them.
assert.strictEqual(clean([
    '[User Authenticator #1/INFO]: UUID of player Bob_7 is 01234567-89ab-cdef-0123-456789abcdef',
    '[Server thread/INFO]: Bob_7[/192.168.1.5:51234] logged in with entity id 5 at (1.5, 64.0, -20.5)',
    '[Server thread/INFO]: Ann[/[2001:db8::7]:51234] logged in with entity id 6 at (1.5, 64.0, -20.5)',
    '[Server thread/INFO]: [Not Secure] <Bob_7> I live at 12 Main Street',
    '[Server thread/INFO] [minecraft/MinecraftServer]: <Eve> hello',
    '[Server thread/INFO]: Bob_7 issued server command: /msg Ann hi',
    '[Server thread/INFO]: Bob_7 was slain by Zombie',
    '[Server thread/INFO]: Ann has made the advancement [Stone Age]',
    '[Server thread/WARN]: Can\'t keep up! Running 2000ms behind'
].join('\n')), [
    '[User Authenticator #1/INFO]: UUID of player ******** is ********',
    '[Server thread/INFO]: ********[/********:51234] logged in with entity id 5 at ********',
    '[Server thread/INFO]: ********[/[********]:51234] logged in with entity id 6 at ********',
    '[Server thread/INFO]: [Not Secure] ********',
    '[Server thread/INFO] [minecraft/MinecraftServer]: ********',
    '[Server thread/INFO]: ******** issued server command: ********',
    '[Server thread/INFO]: ******** was slain by Zombie',
    '[Server thread/INFO]: ******** has made the advancement [Stone Age]',
    '[Server thread/WARN]: Can\'t keep up! Running 2000ms behind'
].join('\n'))

const windows = { folders: { '<home>': 'C:\\Users\\Jane Doe' } }
assert.strictEqual(clean('C:\\Users\\Jane Doe\\AppData\\x c:/users/jane doe/y "C:\\\\Users\\\\Jane Doe\\\\z"', windows), '<home>\\AppData\\x <home>/y "<home>\\\\z"')
assert.strictEqual(clean('C:\\Users\\JANEDO~1\\AppData\\Local\\Temp', windows), 'C:\\Users\\********\\AppData\\Local\\Temp')

// What helps to find the cause.
const useful = [
    'java.lang.NullPointerException: Cannot invoke "net.minecraft.class_310.method_1551()"',
    '    at TRANSFORMER/minecraft@26.4.1/net.minecraft.client.Minecraft.run(Minecraft.java:812)',
    '    at java.base@21.0.1/java.lang.Thread.run(Thread.java:1583) ~[?:?] {re:mixin}',
    '[12:30:45] [main/INFO]: Loading Minecraft 26.2 with Fabric Loader 0.19.3',
    ' - fabric-api 0.161.2+26.2, neoforge-26.2.0.5, neoforge 26.2.0.5, Mod version: 1.2.3.4, sodium@0.8.0-beta.1',
    'Listening on 127.0.0.1 and ::1, Foo::bar, com.sun.proxy.$Proxy12@1a2b3c4d',
    'jnl: http://www.lwjgl.org/ OpenGL 4.1 Metal - 89.4 Apple M1'
].join('\n')
assert.strictEqual(clean(useful), useful)
assert.strictEqual(clean(useful, {}), useful)

// The site drops lines from the end, where the crash is.
const long = clean(Array.from({ length: 30000 }, (_, i) => `line ${i}`).join('\n')).split('\n')
assert.deepStrictEqual([long.length, long.at(-1)], [25000, 'line 29999'])

// One endless line must not freeze the launcher.
for(const piece of ['a', ':', 'a:', '1.', 'a.', 'a@a.', '/Users/', '--uuid ', 'eyJa.', ']: ', ']: aaa[/', ']: <', 'UUID of player ']){
    const start = Date.now()
    clean(piece.repeat(200000 / piece.length))
    assert.ok(Date.now() - start < 2000, `${piece} takes ${Date.now() - start} ms`)
}

async function uploads(){
    let sent
    const answer = (statusCode, body) => async (url, options) => {
        sent = { url: url.href, ...options }
        return Object.assign(Readable.from([Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]), { statusCode })
    }
    const upload = request => LogShare.upload('the log', { userAgent: 'test', request })
    assert.strictEqual(await upload(answer(200, { success: true, url: 'https://mclo.gs/WnMMikq', token: 'x' })), 'https://mclo.gs/WnMMikq')
    assert.deepStrictEqual([sent.url, sent.method, JSON.parse(sent.body)], ['https://api.mclo.gs/1/log', 'POST', { content: 'the log', source: 'PlayClan Launcher' }])
    await assert.rejects(upload(answer(200, { success: false, error: 'No.' })), /refused the log: No\./)
    await assert.rejects(upload(answer(429, 'slow down')), /answered 429/)
    await assert.rejects(upload(answer(200, '<html>')), SyntaxError)
    for(const url of ['https://evil.example/a', 'file:///etc/passwd', 'https://mclo.gs.evil.example/a', undefined]){
        await assert.rejects(upload(answer(200, { success: true, url })), /link that was not expected/)
    }
}

uploads().then(() => console.log('Log sharing checks passed.')).catch(err => {
    console.error(err)
    process.exitCode = 1
})
