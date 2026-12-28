<p align="center"><img src="./app/assets/images/SealCircle.png" width="150px" height="150px" alt="PlayClan Launcher"></p>

<h1 align="center">PlayClan Launcher</h1>

<p align="center"><b>Magyar</b> | <a href="README.en.md">English</a></p>

<em><h5 align="center">(A <a href="https://github.com/dscalzi/HeliosLauncher">Helios Launcher</a> alapján)</h5></em>


<p align="center">Ingyenes, nyílt forráskódú Minecraft launcher, magyarul.</p>


<div align="center"><img src="https://img.shields.io/github/release/PlayClan/PCLauncher.svg?style=for-the-badge&label=STABIL%20VERZI%C3%93" alt="stabil verzió"> <img src="https://img.shields.io/github/release/PlayClan/PCLauncher/all.svg?style=for-the-badge&label=B%C3%89TA%20VERZI%C3%93" alt="béta verzió"></p></div>

![Főképernyő](docs/images/fokepernyo.jpg)
![Verzióválasztó](docs/images/verziok.jpg)
![Modok beállításai](docs/images/modok.jpg)

A PlayClan szerver bezárt. A launcher tovább él, és bármelyik szerverhez vagy egyjátékos módhoz használhatod.

## Funkciók

**Verziók**

* Kész PlayClan verziók, előre összeválogatott modokkal.
* Saját verziók 1.7.10-től a legújabb kiadásig, Vanilla, Fabric, Quilt, NeoForge vagy Forge betöltővel. A Forge telepítőjét neked kell letöltened, a többit a launcher intézi.
* Modrinth modcsomagok telepítése és frissítése, `.mrpack` fájlból is.
* Saját verzió megosztása egyetlen fájlban.
* Importálás a Modrinth Appból, valamint világok és beállítások átmásolása a hivatalos launcherből vagy egy másik verzióból.

**Modok, shaderek és textúracsomagok**

* Keresés, telepítés és frissítés a Modrinthről.
* Figyelmeztetés indítás előtt, ha a Fabric modok nem férnek össze egymással.

**Világok és képernyőképek**

* Világok indítása, mentése, visszaállítása és törlése egy helyen.
* Automatikus mentés indítás előtt, ha változtak a modok vagy a modbetöltő.
* Letöltött pályák hozzáadása behúzással.
* Képernyőképek böngészése és másolása.

**Szerverek**

* Magyar szerverek böngészése az mc-szerverek.hu adataival.
* Csatlakozás egy kattintással, a szerverhez illő verzióval.

**Fiók és kinézet**

* Több Microsoft fiók, gyors váltással. A jelszavadat a launcher nem látja, mert a Microsoft oldalán jelentkezel be.
* Skin és köpeny cseréje, forgatható 3D előnézettel.

**Ha valami elromlik**

* A hibás játékfájlokat a launcher indítás előtt újra letölti.
* A megfelelő Javát a launcher telepíti, ha hiányzik.
* Összeomlás után megmutatja a lehetséges okot, és modok nélkül is elindítja a játékot.
* A hibanaplót megoszthatod az mclo.gs oldalon. A launcher előbb kiveszi belőle a felismert személyes adatokat.
* A felesleges játékfájlokat törli, hogy helyet szabadítson fel.
* Internet nélkül is elindítja a már letöltött verziókat.

A launcher magyarul és angolul használható, és automatikusan frissül.

A PlayClan nem áll kapcsolatban a Mojanggal, a Microsofttal, a Modrinthtel vagy az mclo.gs-szel.

#### Segítségre van szükséged? [Írj nekünk a GitHubon](https://github.com/PlayClan/PCLauncher/issues).

## Letöltés

A launcher Windowsra, macOS-re és Linuxra érhető el. [Töltsd le a legújabb kiadást](https://client.playclan.net/download).

**Támogatott platformok**

| Platform | Fájl |
| -------- | ---- |
| Windows x64 | `PlayClan-Launcher-setup-VERZIÓ-x64.exe` |
| Windows arm64 | `PlayClan-Launcher-setup-VERZIÓ-arm64.exe` |
| macOS x64 | `PlayClan-Launcher-setup-VERZIÓ-x64.dmg` |
| macOS arm64 | `PlayClan-Launcher-setup-VERZIÓ-arm64.dmg` |
| Linux x64 | `PlayClan-Launcher-VERZIÓ-x86_64.AppImage` |
| Linux arm64 | `PlayClan-Launcher-VERZIÓ-arm64.AppImage` |
| Debian / Ubuntu x64 | `PlayClan-Launcher-VERZIÓ-amd64.deb` |
| Debian / Ubuntu arm64 | `PlayClan-Launcher-VERZIÓ-arm64.deb` |

## Konzol

Ahhoz, hogy megnyisd a konzolt, a következő billentyű kombinációt kell lenyomnod:

```console
Ctrl + Shift + i
```

Győződj meg róla, hogy a Console oldalon vagy. Ne másolj be semmit a konzolba, ha mástól kaptál valamilyen kódot, csak akkor ha 100%-ban biztos vagy abban, hogy mit csinál a kód. **Ismeretlen kódok bemásolásával a fiókodat teszed kockára.**

#### Konzol kiexportálása


Ha ki akarod exportálni a Konzolod tartalmát, csak kattints jobb klikkel bárhová és válaszd a **Save as..** menüpontot.
![konzol példa](https://i.imgur.com/uu6BFtS.png)


## Fejlesztés

Amennyiben szeretnéd bővíteni a Launcher-t, vagy csak saját magadnak szeretnéd ki buildelni az alkalmazást.

### Hozzákezdés

**Rendszerkövetelmények**

* [Node.js][nodejs] v24

---

**Repó klónozása és szükséges kiegészítők telepítése**

```console
> git clone https://github.com/PlayClan/PCLauncher.git
> cd PCLauncher
> npm install
```

---

**Launcher elindítása**

```console
> npm start
```

---

**Telepítő készítése**

A  te által használt platformodra való buildelés

```console
> npm run dist
```

Telepítő készítése más platformokra

| Platform    | Parancs              |
| ----------- | -------------------- |
| Windows     | `npm run dist:win`   |
| macOS       | `npm run dist:mac`   |
| Linux       | `npm run dist:linux` |

MacOS-re való buildelés nem minden esetben működhet Windows/Linux rendszereken.

---

### Visual Studio Code

A Launcher fejlesztését a [Visual Studio Code][vscode] segítségével ajánlott elvégezni.

Másold be az alábbi kódot a `.vscode/launch.json` fájlba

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

Ez két debug konfigurációt hoz létre.

#### Főfolyamat debugolása (alapértelmezett)

Ez lehetővé teszi az Electron [főfolyamatának][mainprocess] debugolását. A DevTools ablak megnyitásával a [renderelő folyamat][rendererprocess] parancsfájlok debugolását végezheted el.

#### Renderelő folyamat debugolása

Ez lehetővé teszi az Electron [renderelő folyamat][rendererprocess] debugolását. Ehhez telepítened kell a [Debugger for Chrome][chromedebugger] bővítményt.

Vedd figyelembe, hogy **nem** nyithatsz meg DevTools ablakot, miközben ezt a debug konfigurációt használod. A Chromium csak egy debugolót engedélyez, egy másik megnyitása után összeomlik a program.

---

### Megjegyzés a harmadik fél általi használathoz

Kérjük, nevezd meg az eredeti készítőt, és adj meg egy linket az eredeti forráshoz. Ez egy ingyenes szoftver, kérjük, legalább ennyit tegyél meg. <small>*(Az [eredeti készítő][fork] kérése)*</small>

A Microsoft Authentication beállításához lásd: https://github.com/PlayClan/PCLauncher/blob/master/docs/MicrosoftAuth.md.

---

## Források

* [Helios Launcher][fork]
* [Helios Launcher Wiki][wiki]
* [Nebula (Distribution.json fájl készítése)][nebula]

[nodejs]: https://nodejs.org/en/ 'Node.js'
[vscode]: https://code.visualstudio.com/ 'Visual Studio Code'
[mainprocess]: https://electronjs.org/docs/tutorial/application-architecture#main-and-renderer-processes 'Main Process'
[rendererprocess]: https://electronjs.org/docs/tutorial/application-architecture#main-and-renderer-processes 'Renderer Process'
[chromedebugger]: https://marketplace.visualstudio.com/items?itemName=msjsdiag.debugger-for-chrome 'Debugger for Chrome'
[wiki]: https://github.com/dscalzi/HeliosLauncher/wiki 'wiki'
[fork]: https://github.com/dscalzi/HeliosLauncher 'fork'
[nebula]: https://github.com/dscalzi/Nebula 'dscalzi/Nebula'
