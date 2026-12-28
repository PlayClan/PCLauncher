<p align="center"><img src="./app/assets/images/SealCircle.png" width="150px" height="150px" alt="PlayClan Launcher"></p>

<h1 align="center">PlayClan Launcher</h1>

<p align="center"><a href="README.md">Magyar</a> | <b>English</b></p>

<em><h5 align="center">(Based on <a href="https://github.com/dscalzi/HeliosLauncher">Helios Launcher</a>)</h5></em>

<p align="center">A free, open source Minecraft launcher in Hungarian and English.</p>

<div align="center"><img src="https://img.shields.io/github/release/PlayClan/PCLauncher.svg?style=for-the-badge&label=STABLE" alt="stable version"> <img src="https://img.shields.io/github/release/PlayClan/PCLauncher/all.svg?style=for-the-badge&label=BETA" alt="beta version"></div>

![Main screen](docs/images/en/main.jpg)
![Version selector](docs/images/en/versions.jpg)
![Mod settings](docs/images/en/mods.jpg)

The PlayClan server has closed. The launcher lives on, and you can use it for any server or for single player.

## Features

**Versions**

* Ready-made PlayClan versions with mods picked for them.
* Your own versions, from 1.7.10 to the latest release, with Vanilla, Fabric, Quilt, NeoForge or Forge. You have to download the Forge installer yourself, and the launcher does the rest.
* Installing and updating Modrinth modpacks, also from an `.mrpack` file.
* Sharing your own version as a single file.
* Importing from the Modrinth App, and copying worlds and settings from the official launcher or another version.

**Mods, shaders and texture packs**

* Searching, installing and updating from Modrinth.
* A warning before you start if your Fabric mods do not work together.

**Worlds and screenshots**

* Starting, backing up, restoring and deleting worlds in one place.
* An automatic backup before you start if the mods or the mod loader have changed.
* Adding downloaded maps by dropping them in.
* Browsing and copying screenshots.

**Servers**

* Browsing Hungarian servers with data from mc-szerverek.hu.
* Joining with one click, in a version the server supports.

**Account and looks**

* Several Microsoft accounts with quick switching. The launcher never sees your password, because you sign in on Microsoft's own page.
* Changing your skin and cape, with a 3D preview you can turn.

**When something goes wrong**

* The launcher downloads damaged game files again before it starts the game.
* It installs the right Java if it is missing.
* After a crash it shows the likely cause, and it can start the game without mods.
* You can share the crash log on mclo.gs. The launcher first removes the personal data it recognises.
* It deletes game files you no longer need, to free up space.
* It starts versions you have already downloaded without internet.

The launcher works in Hungarian and English, and it updates itself.

PlayClan is not affiliated with Mojang, Microsoft, Modrinth or mclo.gs.

#### Need help? [Write to us on GitHub](https://github.com/PlayClan/PCLauncher/issues).

## Download

The launcher runs on Windows, macOS and Linux. [Download the latest release](https://client.playclan.net/en/download).

**Supported platforms**

| Platform | File |
| -------- | ---- |
| Windows x64 | `PlayClan-Launcher-setup-VERSION-x64.exe` |
| Windows arm64 | `PlayClan-Launcher-setup-VERSION-arm64.exe` |
| macOS x64 | `PlayClan-Launcher-setup-VERSION-x64.dmg` |
| macOS arm64 | `PlayClan-Launcher-setup-VERSION-arm64.dmg` |
| Linux x64 | `PlayClan-Launcher-VERSION-x86_64.AppImage` |
| Linux arm64 | `PlayClan-Launcher-VERSION-arm64.AppImage` |
| Debian / Ubuntu x64 | `PlayClan-Launcher-VERSION-amd64.deb` |
| Debian / Ubuntu arm64 | `PlayClan-Launcher-VERSION-arm64.deb` |

## Console

To open the console, press this key combination:

```console
Ctrl + Shift + i
```

Make sure that you are on the Console tab. Do not paste code that someone gave you unless you are 100% sure what it does. **Pasting unknown code puts your account at risk.**

#### Exporting the console

To export the contents of the console, right-click anywhere in it and choose **Save as..**.

![Console example](https://i.imgur.com/uu6BFtS.png)

## Development

This section is for you if you want to extend the launcher or build it yourself.

### Getting started

**System requirements**

* [Node.js][nodejs] v24

---

**Clone the repository and install the dependencies**

```console
> git clone https://github.com/PlayClan/PCLauncher.git
> cd PCLauncher
> npm install
```

---

**Start the launcher**

```console
> npm start
```

---

**Build an installer**

To build for the platform you are on:

```console
> npm run dist
```

To build for another platform:

| Platform    | Command              |
| ----------- | -------------------- |
| Windows     | `npm run dist:win`   |
| macOS       | `npm run dist:mac`   |
| Linux       | `npm run dist:linux` |

Building for macOS may not work on Windows or Linux.

---

### Visual Studio Code

We recommend [Visual Studio Code][vscode] for working on the launcher.

Copy this into `.vscode/launch.json`:

```JSON
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Debug Main Process",
      "type": "node",
      "request": "launch",
      "cwd": "${workspaceFolder}",
      "program": "${workspaceFolder}/node_modules/electron/cli.js",
      "args" : ["."],
      "outputCapture": "std"
    },
    {
      "name": "Debug Renderer Process",
      "type": "chrome",
      "request": "launch",
      "runtimeExecutable": "${workspaceFolder}/node_modules/.bin/electron",
      "windows": {
        "runtimeExecutable": "${workspaceFolder}/node_modules/.bin/electron.cmd"
      },
      "runtimeArgs": [
        "${workspaceFolder}/.",
        "--remote-debugging-port=9222"
      ],
      "webRoot": "${workspaceFolder}"
    }
  ]
}
```

This creates two debug configurations.

#### Debug the main process (default)

This lets you debug Electron's [main process][mainprocess]. To debug scripts in the [renderer process][rendererprocess], open the DevTools window.

#### Debug the renderer process

This lets you debug Electron's [renderer process][rendererprocess]. You need the [Debugger for Chrome][chromedebugger] extension for it.

You **cannot** open a DevTools window while you use this debug configuration. Chromium only allows one debugger, and opening a second one crashes the program.

---

### Note on third-party use

Please credit the original author and link to the original source. This is free software, so please do at least that much. <small>*(A request from the [original author][fork])*</small>

To set up Microsoft sign-in, see [docs/MicrosoftAuth.md](docs/MicrosoftAuth.md).

---

## Resources

* [Helios Launcher][fork]
* [Helios Launcher Wiki][wiki]
* [Nebula (creates the distribution.json file)][nebula]

[nodejs]: https://nodejs.org/en/ 'Node.js'
[vscode]: https://code.visualstudio.com/ 'Visual Studio Code'
[mainprocess]: https://electronjs.org/docs/tutorial/application-architecture#main-and-renderer-processes 'Main Process'
[rendererprocess]: https://electronjs.org/docs/tutorial/application-architecture#main-and-renderer-processes 'Renderer Process'
[chromedebugger]: https://marketplace.visualstudio.com/items?itemName=msjsdiag.debugger-for-chrome 'Debugger for Chrome'
[wiki]: https://github.com/dscalzi/HeliosLauncher/wiki 'wiki'
[fork]: https://github.com/dscalzi/HeliosLauncher 'fork'
[nebula]: https://github.com/dscalzi/Nebula 'dscalzi/Nebula'
