# Modrinth on the mods page

Status: built, not released. Written 2026-12-26.

## What changes for the player

The **Mods** page gets two tabs. **Installed** lists every mod with its icon, version, and any newer file for the selected Minecraft version. **Browse** searches Modrinth and shows only Fabric mods for that version. Updates no longer wait for a new distribution.

## It is possible without hosting the mods yourself

I looked up the SHA-1 hash of every mod in your `distribution.json` on Modrinth. A match means that Modrinth has the identical file.

| Minecraft | Mods | On Modrinth | Newer compatible file | Size on Modrinth |
|---|---|---|---|---|
| 26.2 | 56 | 56 | 40 | 327 of 327 MB |
| 26.1.2 | 58 | 58 | 36 | 328 of 328 MB |
| 1.21.10 | 67 | 62 | 42 | 414 of 443 MB |
| 1.21.7 | 73 | 72 | 41 | 411 of 438 MB |

The newer files include some beta and alpha releases. These mods are not on Modrinth:

- 1.21.10: `betterstats-4.0.0`, `IAS-9.0.6-SNAPSHOT`, `playclan-launcher`, `tcdcommons-4.0.1`, `waveycapes-fabric-1.6.2`
- 1.21.7: `playclan-launcher`

Two ways to use Modrinth, and they stack:

1. **The distribution points at Modrinth.** `helios-core` downloads from whatever `artifact.url` says, and the install path comes from the module id, not the URL. The files are identical, so the MD5 values stay. This needs no launcher release (step 0).
2. **The launcher installs and updates mods itself.** This needs launcher code (steps 1 to 5).

## Updates must be checked as a set

Mods constrain each other in their own `fabric.mod.json`:

- `iris` 1.11.2 needs `sodium` 0.9.x.
- `sodium` 0.9.1 breaks `iris` 1.11.1 and older.
- `sodium-extra` and `reeses-sodium-options` need `sodium` 0.9.1 or newer.

Modrinth's dependency list is not enough. The newest `sodium` lists no dependencies on Modrinth. So the launcher reads `depends` and `breaks` from each jar before it turns an update on. It also checks the `minecraft` and `fabricloader` ranges.

- A mod whose newest version cannot go in falls back to its next older one that is still newer than the installed one. The whole set is checked again each time. The launcher tries at most 30 older versions of a mod.
- The mod that declares a clash steps back first.
- A jar can accept an old build that it was not made for. So an update that Modrinth lists as built for a newer version of another mod being updated waits until that version can go in too.
- After **Update all**, a newest version that could not go in is not offered again. The row says so, and the reason shows on hover. It is offered again when anything that decides it changes: a new release, another mod's version, a mod switched on or off, or the loader version. The launcher records it under `held` in `modrinth.json`.
- Installing a mod from **Browse** has no fallback yet.

The launcher runs the same check when the player presses **Play**. It offers to revert an update, turn a mod on or off, or download a missing library. The player can also start without changes, or cancel. A jar the launcher cannot read is left out of the check and never blocks a launch.

## Picking a version

The player can pick any version Modrinth marks for this game version, older ones included.

- An installed mod or pack shows its version as a button. A search result has **Versions** beside **Install**.
- The list also shows the installed version, and for a shader or texture pack the distribution's version, when Modrinth does not mark it for this game version.
- **Install** and **Update** still take the newest version that fits.
- A picked mod version that clashes with another mod goes in only if the player confirms. The check before launch runs as before.
- Picking the pack's own version of a mod removes the override. Picking a pack file that is still on disk downloads nothing.
- A picked older version is not pinned. **Update all** moves it to the newest again.

## A newer Fabric Loader

A pack ships one loader version, and newer mods can ask for a newer one. When an update is held back for that reason, the Mods tab offers the newest stable loader from `meta.fabricmc.net`.

- `fabricloader.js` takes the launch profile and its libraries from Fabric. It checks every file against its SHA-1. It accepts only properties and on/off switches as Java start options.
- Before it downloads anything, it checks that no installed mod refuses the new loader.
- The libraries go into the shared `libraries` folder. The instance records the choice in `fabric-loader.json`. The pack's files are not changed.
- The newer loader starts the game only while it is newer than the pack's and all of its files are present. A pack that ships the same loader or a newer one takes over.
- **Revert loader** removes the record. **Play** then offers to revert the mods that need the newer loader.

## Modrinth's rules

Sources: [API docs](https://docs.modrinth.com/api/), [Terms](https://modrinth.com/legal/terms), and [Content Rules](https://modrinth.com/legal/rules), read 2026-12-26. This is my reading, not legal advice.

| Rule | What the launcher does |
|---|---|
| Send a `User-Agent` that identifies the app. Generic ones risk a block. | `PlayClan/PCLauncher/<version> (github.com/PlayClan/PCLauncher)` |
| 300 requests per minute for each IP address. The `X-Ratelimit-*` headers report it. | Use the batch endpoints, cache answers, and stop until the reset time. |
| Do not overburden the service. | Check for updates when the page opens. Keep each answer for one hour. Fetch each icon once. |
| Public reads need no token. | Send none. |
| The Terms allow personal, non-commercial use. | Keep the feature free. Ask Modrinth before you add anything paid. |
| The Terms say not to use their name or logo without written permission, and not to imply endorsement. | No logo. Use the name only to say where mods come from. Say "not affiliated". |
| The API license covers display and query. It does not grant redistribution of files. | Download from Modrinth for each player. Never mirror. |
| A retired API version returns HTTP 410. | Show "Modrinth is unavailable" and keep launching from the files on disk. |

No feature here needs an email, an account, or an API key. A free launcher meets the non-commercial condition. To name Modrinth as the source of the files is normally fine in my judgment. If you want written permission for the name anyway, ask `support@modrinth.com`. That is optional.

### Your server already re-hosts restricted mods

On 26.2, five mods are "All Rights Reserved": `coolrain`, `flashback`, `fps-reducer`, `fusion-connected-textures`, and `physicsmod`. Others have custom licenses, including the four `tr7zw` mods and `sodium`. I have not read each license. A copy on `api.playclan.net` may need the author's permission. After step 0, players no longer download the Modrinth copies from your server. Delete the server copies when you trust the change.

## Notices

Players accept nothing and need no account. The Terms, the [Privacy Policy](https://modrinth.com/legal/privacy), and the API docs do not ask an app to make its users agree. The Terms bind by use, and Modrinth offers its service to people aged 13 or older. Modrinth records the IP address, country, HTTP headers, and file for each download, and anonymizes them after 24 months.

So there is no accept button. Both tabs show a short notice.

### Browse tab

English:

> Mods here are downloaded from Modrinth, a separate service. PlayClan does not make or check them and is not affiliated with Modrinth. A mod can crash the game or clash with other mods. Searching and update checks send Modrinth your searches, your IP address, and fingerprints of your mod files. [Modrinth Terms](https://modrinth.com/legal/terms) and [Privacy Policy](https://modrinth.com/legal/privacy) apply, and Modrinth requires you to be 13 or older.

Hungarian:

> Az itt található modok a Modrinthről, egy külön szolgáltatásból töltődnek le. A PlayClan nem készíti és nem ellenőrzi őket, és nem áll kapcsolatban a Modrinthtel. Egy mod összeomlaszthatja a játékot, vagy ütközhet más modokkal. A keresés és a frissítések ellenőrzése elküldi a Modrinthnek a keresésedet, az IP-címedet és a modfájljaid ujjlenyomatát. A Modrinth [felhasználási feltételei](https://modrinth.com/legal/terms) és [adatvédelmi szabályzata](https://modrinth.com/legal/privacy) érvényesek, és a Modrinth legalább 13 éves kort ír elő.

### Installed tab

Pack mods download from Modrinth, and update checks run, before a player ever opens **Browse**. One line on **Installed** says so.

> Mods download from Modrinth, and update checks send it fingerprints of your mod files and your IP address. PlayClan is not affiliated with Modrinth.

> A modok a Modrinthről töltődnek le, és a frissítések ellenőrzése elküldi neki a modfájljaid ujjlenyomatát és az IP-címedet. A PlayClan nem áll kapcsolatban a Modrinthtel.

## Page layout

```
Mod settings
[ PlayClan (26.2)  Fabric ]                         [Change]
 Installed (56)    Browse Modrinth
 [ Search installed mods...          ]  [ Update all (40) ]
 [icon] Sodium                              [Update] (on)
        0.9.1 -> 0.9.4 . PlayClan pack
 [icon] A mod you added                     Up to date (on) [Remove]
```

```
 [ Notice text                                             ]
 [ Search Modrinth...                ]  [ Most downloaded v ]
 Showing Fabric mods for Minecraft 26.2
 [icon] Name, short description                    [Install]
        1.2M downloads . license . View on Modrinth
```

Required pack mods keep their locked switch. The filter comes from the selected version, so the player cannot pick an incompatible file.

## Data

One file for each version, `instances/<server id>/modrinth.json`, records the pack mods the player updated:

```json
{
	"overrides": {
		"<module id without its version>": {
			"md5": "",
			"file": "",
			"versionId": "",
			"version": ""
		}
	}
}
```

- The updated jar goes into `modrinth-overrides`. `ProcessBuilder` loads it instead of the pack's jar.
- The pack's own jar stays where it is, so file repair never fights the update.
- When the distribution changes that mod, the MD5 no longer matches and the launcher drops the override.
- A mod the player adds goes into the instance's `mods` folder. It is not recorded, because its hash identifies it.
- Every download goes to a temporary file, is checked against Modrinth's SHA-512, and is then renamed into place.
- Icons and titles of installed mods go into `modrinth-cache` in the launcher folder. The list shows them at once, also with no connection.
- Before the first start the pack's jars do not exist yet. Their Modrinth download addresses name the project, so their icons still show.
- A launch waits for an update or a download that is still running.
- **Download** on a version that was never started runs the same file check a launch runs, without the launch.

## Shader and resource packs

The Packs page uses the same client. A pack is a zip in `shaderpacks` or `resourcepacks`. Nothing is recorded about it, because its hash identifies it.

- The distribution lists its shader zips as untracked, so file repair only downloads one that is missing. An update never overwrites or removes such a zip. The newer one is added beside it, and `config/iris.properties` moves to it if the old one was chosen.
- An update to a pack the player added puts the old zip in the trash. `config/iris.properties` or `options.txt` then names the new file, and a shader's `.zip.txt` settings are copied.
- Only the newest installed copy of a project is offered an update.
- The list hides a shipped zip while a newer copy of the same project is beside it.

## Code

| File | Holds |
|---|---|
| `app/assets/js/modrinth.js` | the API client and the download check |
| `app/assets/js/packstore.js` | installing and updating shader and resource packs |
| `app/assets/js/scripts/packs.js` | the Packs page |
| `app/assets/js/modstore.js` | overrides, updates, and dependencies |
| `app/assets/js/modcompat.js` | the `fabric.mod.json` check and its fixes |
| `app/assets/js/modcache.js` | saved icons and titles |
| `app/assets/js/scripts/mods.js` | the page and the check before launch |

Run `node scripts/check-modrinth.js` to check the first four without a network.

## Distribution

`modrinth_urls.py` in `Nebula Data` points `artifact.url` at Modrinth for each mod that Modrinth has. The MD5 values and install paths do not change, so players download nothing again. It moved 248 of 254 downloads. The other 6 stay on your server.

To rebuild the distribution, run these in order:

1. `node dist/index.js g distro` in `Nebula`.
2. `python3 reorder.py` in `Nebula Data`.
3. `python3 modrinth_urls.py` in `Nebula Data`.

The copy from before the change is `distribution.before-modrinth.json`.

## What you do next

1. Start the game once with an updated `sodium` and `iris`, then revert and start it again.
2. Upload `distribution.json`.
3. Install the game into an empty data folder, and check that it reaches the title screen.
4. Tell players in the launcher news that pack mods now download from Modrinth.
5. Keep your server copies until you trust the change.

`helios-core` downloads with its library's default `User-Agent`. Modrinth states its `User-Agent` rule for the API and says nothing about `cdn.modrinth.com`. A block there is unlikely in my judgment, but I have not proved it.

## Not proven yet

- No real mod file was downloaded, and no game was started with a newer mod. The tests used a made-up Modrinth.
- I did not read the individual mod licenses.
- Windows and Linux are untested.
