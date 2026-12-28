# Custom versions

## What changes for the player

The version select gets two tabs. **Official** lists the distribution's versions, as today. **Custom** lists versions the player makes: a Minecraft release plus Vanilla, Fabric, Quilt, NeoForge, or Forge. Each custom version has its own game folder, memory, Java, mods, and saves.

## Design

A custom version is stored as a small record and turned into the same server object that the distribution produces. The rest of the launcher reads it like any other version.

```js
// config.json
customVersions: [{
    id: 'custom-1.21.4-fabric-k3f9',   // also the instance folder
    name: '1.21.4 Fabric',
    minecraft: '1.21.4',
    loader: { type: 'fabric', version: '0.17.2' }   // type: vanilla | fabric | quilt | neoforge | forge
}]
```

Four rules hold everything together.

- `distromanager.js` appends custom versions to `distro.servers` after every load. They never go into `rawDistribution`, so they are never written into the distribution cache.
- One function, `loaderOf(serv)`, answers which loader a version uses. `processbuilder.js`, `mods.js`, and `packs.js` call it instead of looking for a Fabric module.
- `FullRepair` cannot verify a custom version. Its child process reads the distribution from disk and looks the id up there. Custom versions get their own child, `customrepair.js`, which runs `MojangIndexProcessor` and then the loader installer, and reports progress with the same messages.
- Java comes from the Minecraft version file (`javaVersion.majorVersion`). The distribution default would pick Java 21 for 26.x, which needs Java 25.

## What the sources offer

Read on 2026-12-27.

| Loader | Minecraft versions | How it installs |
|---|---|---|
| Vanilla | 105 releases in Mojang's list | Mojang's files |
| Fabric | 1.14 and newer | A JSON profile and libraries. `fabricloader.js` already does this. |
| Quilt | 1.14.4 and newer | The same shape as Fabric. Its libraries carry no checksum in the profile. |
| NeoForge | 1.20.2 and newer | An installer jar, run with `--installClient <folder>` |
| Forge | 1.1 and newer, per the promotions file | An installer jar. `--installClient` is confirmed for the current installer only. |

Fabric and Quilt list every loader for every Minecraft version, also those too old for it. `fabricloader.js` asks which loader the newest Fabric API for that Minecraft version needs, and leaves older ones out. Modrinth names the Fabric API version, and its `fabric.mod.json` on GitHub names the loader. Quilt loaders are compared by the Mixin library they share with Fabric. When there is no answer, only the newest stable loader is offered.

The Forge and NeoForge installers refuse a folder with no `launcher_profiles.json`. The launcher writes an empty one into `common/`, which already has the `versions/` and `libraries/` layout the installers expect.

## Limits in the first release

- Releases only. Snapshot ids break the launcher's version comparison.
- 1.7.10 and newer. Older versions use an asset layout the launcher does not build.
- On Apple Silicon and on Windows on ARM, releases before 1.19 run on an Intel Java, under Rosetta or the emulation of Windows 11. Mojang ships no arm64 files for them.
- No OptiFine, no LiteLoader, no modpack files (`.mrpack`).
- Conflict checks between mods stay Fabric only. They read `fabric.mod.json`.

## Decision for you: how Forge is downloaded

Forge asks launchers not to do this automatically. The text is in its installer source: "Please do not automate the download and installation of Forge. Our efforts are supported by ads from the download page."

- **Recommended.** The launcher opens Forge's download page. The player downloads the installer there and picks the file in the launcher, which runs it. This is one extra step, only for Forge.
- Download it automatically and show Forge's Patreon link.
- Leave Forge out. NeoForge covers most newer mods.

This decision is needed at U5, not before.

## Units, in landing order

```
U1 engine ─ U2 picker ─┬─ U3 Fabric and Quilt ─ U4 mods and packs
                       ├─ U5 NeoForge and Forge ─ U7 old versions
                       └─ U6 copy data and quick join
```

You review U1, U2, and U5 before the next unit starts. U1 touches the launch path of official versions, U2 changes how the launcher looks, and U5 runs a downloaded program.

Every live check that starts a game downloads files from Mojang or a loader. Each one needs your approval first, and the test folders are deleted afterwards.

### U1. A custom vanilla version launches

- [ ] Depends on: nothing.
- [ ] Files: new `customversions.js` and `customrepair.js`, `configmanager.js`, `distromanager.js`, `scripts/landing.js`, `processbuilder.js`, new `scripts/check-custom.js`.
- [ ] Change: store the record, build the server object, verify and download, launch with no modules. Apply Mojang's log settings argument, which the launcher ignores today. Without it, versions 1.7 to 1.18.0 are open to the Log4Shell attack through server chat. Start offline from the files already on disk.
- [ ] You see: a record added by hand reaches the title screen.
- [ ] Unit check: record to server object, Java per version, log argument present, distribution cache unchanged.
- [ ] Live check: 1.21.4 and 1.12.2 reach the title screen. An official version still launches.
- [ ] Performance check: none. The official launch path does the same work.

### U2. The new version select

- [ ] Depends on: U1.
- [ ] Files: `overlay.ejs`, `scripts/overlay.js`, `launcher.css`, both language files.
- [ ] Change: Official and Custom tabs. A form with Minecraft version, loader, loader version (newest stable selected), and name. Rename and delete. Delete keeps the folder unless the player confirms removing its worlds.
- [ ] You see: create a vanilla version and play it without editing files.
- [ ] Unit check: loaders unavailable for a version are disabled, delete removes only what was confirmed.
- [ ] Live check: screenshots of both tabs and the form in both languages.
- [ ] Performance check: none.

### U3. Fabric and Quilt

- [ ] Depends on: U2.
- [ ] Files: `fabricloader.js`, `customrepair.js`, `processbuilder.js`.
- [ ] Change: reuse the Fabric installer for custom versions and add Quilt's address. Merge loader libraries so the loader's copy wins over Mojang's.
- [ ] You see: both start and load a jar dropped into the mods folder.
- [ ] Unit check: profile validation rejects an unknown download host.
- [ ] Live check: each reaches the title screen with one mod.
- [ ] Performance check: none.

### U4. Mods, shaders, and textures

- [ ] Depends on: U3.
- [ ] Files: `scripts/mods.js`, `scripts/packs.js`, `modstore.js`, `modrinth.js`, `scripts/settings.js`.
- [ ] Change: Modrinth searches use the version's loader. Quilt also accepts Fabric mods. Hide the distribution's required and optional mod lists. Vanilla shows that mods need a loader. Shaders offer to install Iris where Iris exists. The Fabric loader update button becomes a loader version choice on the custom version.
- [ ] You see: install a mod, a shader, and a texture pack from Modrinth into a custom version.
- [ ] Unit check: loader per version, Quilt query.
- [ ] Live check: the three installs, then launch.
- [ ] Performance check: none.

### U5. NeoForge and Forge 1.13 and newer

- [ ] Depends on: U2, and your Forge decision.
- [ ] Files: `customrepair.js`, `customversions.js`, `processbuilder.js`, picker.
- [ ] Change: get the installer, check its published checksum, run it with the version's Java into `common/`, read the version file it writes.
- [ ] You see: a NeoForge and a Forge version reach the title screen.
- [ ] Unit check: installer arguments, checksum mismatch stops the install.
- [ ] Live check: NeoForge 1.21.4, Forge 1.20.1 and 1.16.5.
- [ ] Performance check: note the first install time.

### U6. Bring your data, join any server

- [ ] Depends on: U2.
- [ ] Files: picker, `scripts/landing.js`, `dropinmodutil.js`, `scripts/servers.js`.
- [ ] Change: the form gets "Copy from": nothing, the official Minecraft Launcher, or another version. It copies settings, worlds, screenshots, and the server list. It warns that a world from a newer Minecraft can break in an older one. The automatic first-launch offer ignores custom versions. A server in the list with no matching version offers to create one.
- [ ] You see: a new custom version with your official launcher worlds, and quick join on a server the distribution cannot reach.
- [ ] Unit check: the automatic offer never picks a custom version, copy leaves the source unchanged.
- [ ] Live check: copy from a fake `.minecraft` folder.
- [ ] Performance check: none.

### U7. Old versions

- [ ] Depends on: U5.
- [ ] Files: `scripts/landing.js`, `processbuilder.js`, `customrepair.js`.
- [ ] Change: on Apple Silicon, use an Intel Java for versions without arm64 files. Forge 1.12.2 and older.
- [ ] Prototype first: both rest on unproven behaviour.
- [ ] You see: 1.12.2 Forge starts on your Mac.
- [ ] Unit check: Java architecture per version.
- [ ] Live check: 1.12.2 and 1.16.5 on Apple Silicon.
- [ ] Performance check: none.

## Already works, to confirm during U2

Crash help, world backups, memory and Java settings, the server list, and Discord status are keyed by version id or folder. None of this has been run with a custom version.

## Not proven yet

- The Forge and NeoForge installers running headless into `common/`.
- Windows and Linux for all of it.
