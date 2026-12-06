# Native packaging

- **Windows** — `windows/`: builds `Storely-POS-Setup-<version>-x64.exe`, a
  regular Windows installer (no Docker needed). See
  [windows/README.md](windows/README.md) for what it installs and how to build it.
- **Ubuntu / Debian** — `deb/`: the `.deb` package (runs the Docker Compose stack
  under systemd).
- **Tray helper** — `tray/`: optional system-tray companion.

Docker Compose and the CasaOS app run on Windows, macOS, Linux, NAS, or a VPS.
