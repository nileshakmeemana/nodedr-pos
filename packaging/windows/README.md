# Storely POS for Windows (`.exe` installer)

`Storely-POS-Setup-<version>-x64.exe` installs Storely POS on a 64-bit
Windows 10 or 11 PC. There's no Docker or Node.js to install and no terminal to
open: double-click **Storely POS** and the till opens in its own window.

## What the installer does

| | |
| --- | --- |
| Program | `C:\Program Files\Storely POS\` — `Storely POS.exe` (launcher), bundled `node.exe`, the API and the web app |
| Shop data | `C:\ProgramData\Storely POS\` — `data\pos.db` (the database), product photos, signatures, `logs\`, `config.json`. **Kept** on upgrade and on uninstall |
| Shortcuts | Start menu: *Storely POS*, *Stop Storely POS*, *Storely POS data folder*, *Uninstall*. Optional desktop icon |
| Start with Windows | Optional (on by default): starts the POS in the background at sign-in so tablets can connect before anyone opens the window |
| Network | Optional (on by default): opens TCP port **1994** on *private* networks so tablets/phones on the shop Wi-Fi can use `http://<this-pc>:1994`. The API (port 4000) only listens on this PC |

Opening **Storely POS** starts two background processes (the API and the web
server) if they aren't already running, shows a "Starting…" screen, then opens
the POS in a Microsoft Edge app window (no tabs or address bar). Closing the
window leaves the servers running for other devices; use **Stop Storely POS**
to shut them down. Upgrading: run the newer installer over the old one — it
stops the running POS, replaces the program files and keeps your data.

Ports live in `C:\ProgramData\Storely POS\config.json`
(`{"webPort": 1994, "apiPort": 4000}`) if 1994 is already taken on a PC.

**Back up** by copying `C:\ProgramData\Storely POS\data` while the POS is
stopped.

## Build it from source

The installer is built **on Linux** — no Windows machine needed. Windows
binaries are fetched rather than compiled:

- `node.exe` from the `node-win-x64` npm package,
- `better-sqlite3`'s official Windows prebuild for that Node.js version,
- `usb`'s Windows prebuild (shipped inside its npm package),
- `sharp`'s Windows package for Next.js image handling,
- the Prisma client is JavaScript + WebAssembly (no platform engine), and
  database migrations run through `backend/src/lib/migrate.js` (better-sqlite3)
  instead of Prisma's per-platform schema-engine binary.

### Option A — GitHub Actions (easiest)

The **Windows installer** workflow (`.github/workflows/windows.yml`) builds the
installer on every push to `master`, then installs it on a real Windows runner,
starts it, makes a sale, stops it and uninstalls it.

1. Open the repository on GitHub → **Actions** → **Windows installer**.
2. Open the latest run → **Artifacts** → download `storely-pos-windows`.
3. To publish it on a release: **Run workflow**, enter a version such as
   `1.7.0`. The `.exe` and its SHA-256 are attached to release `v1.7.0`.

### Option B — on your own machine (Ubuntu, Debian, or WSL on Windows)

```bash
# one-time: Node.js 24, NSIS and ImageMagick
sudo apt-get install -y nsis imagemagick curl
# (install Node.js 24 from https://nodejs.org or nvm)

git clone https://github.com/nileshakmeemana/nodedr-pos.git
cd nodedr-pos
npm ci --prefix backend
npm ci --prefix frontend
packaging/windows/build-windows.sh
```

The installer appears in `dist/windows/`, with a `.sha256` next to it. On
Windows 10/11 you can run these commands in **WSL** (Ubuntu) and copy the
`.exe` out of `\\wsl$\Ubuntu\home\<you>\nodedr-pos\dist\windows\`.

Options: `NODE_WIN_VERSION=24.23.0` picks the bundled Node.js version;
`SKIP_FRONTEND_BUILD=1` reuses an existing `frontend/.next` build.

### How the build fits together

```
packaging/windows/
  build-windows.sh   assembles dist/windows/stage/ and runs makensis twice
  launcher.nsi       → "Storely POS.exe" (hidden launcher, carries the app icon)
  installer.nsi      → Storely-POS-Setup-<version>-x64.exe
  app/start.js       starts/stops the servers, opens the window
  app/loading.html   "Starting…" screen shown while the servers come up
  prune.js           drops the Prisma CLI/Studio from the bundle (not used at runtime)
  assets/app-icon.png  source of the .exe / installer icon (converted to .ico)
  assets/logo.png      wordmark on the loading screen
```

To change the icon or logo, replace the two files in `assets/` and rebuild.
The web app's own icons and wordmarks are in `frontend/public/` and
`frontend/app/` (`icon.png`, `apple-icon.png`, `favicon.ico`).

## Notes

- **Unsigned.** The first time it runs, Windows SmartScreen shows *"Windows
  protected your PC"*: choose **More info → Run anyway**. Signing the `.exe`
  with a code-signing certificate removes this.
- **Receipt and label printers**: print through the installed Windows printer
  driver (the default *browser* print method in Settings). The direct-USB
  method is designed for Linux/Docker tills.
- Uninstalling keeps `C:\ProgramData\Storely POS`. Delete that folder by hand to
  remove all shop data.
