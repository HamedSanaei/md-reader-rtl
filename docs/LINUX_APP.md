# Standalone Linux App (GitHub-only documentation)

Md Reader RTL also provides standalone offline Linux desktop packages built from this repository under `desktop/`. It is independent of Visual Studio Code and is not required by the VS Code extension.

## Supported distributions and architecture

- **Architecture**: `x86_64` (`amd64`) only. ARM64 is not published until independently built and verified.
- **Debian / Ubuntu**: `MdReaderRTL-<VERSION>-linux-x64.deb` (plus `.sha256`).
- **Arch Linux**: `MdReaderRTL-<VERSION>-linux-x64.pacman` (plus `.sha256`).

## Install on Debian / Ubuntu (x86_64)

1. Download `MdReaderRTL-<VERSION>-linux-x64.deb` and `MdReaderRTL-<VERSION>-linux-x64.deb.sha256` from [GitHub Releases](https://github.com/HamedSanaei/md-reader-rtl/releases).
2. Verify the checksum:
   ```sh
   sha256sum -c MdReaderRTL-<VERSION>-linux-x64.deb.sha256
   ```
3. Install with `apt` so runtime dependencies are resolved automatically:
   ```sh
   sudo apt install ./MdReaderRTL-<VERSION>-linux-x64.deb
   ```
4. Launch from your desktop application menu (**Md Reader RTL**) or terminal (`md-reader-rtl path/to/file.md`) as a normal unprivileged user.

### Upgrade or remove (Debian / Ubuntu)

- **Upgrade**: download the new `.deb`, verify its checksum, and run `sudo apt install ./MdReaderRTL-<NEW_VERSION>-linux-x64.deb`. User settings under `~/.config/Md Reader RTL/` and your Markdown documents are preserved.
- **Remove**: `sudo apt remove md-reader-rtl`. User settings and documents are left untouched.

## Install on Arch Linux (x86_64)

1. Download `MdReaderRTL-<VERSION>-linux-x64.pacman` and `MdReaderRTL-<VERSION>-linux-x64.pacman.sha256` from [GitHub Releases](https://github.com/HamedSanaei/md-reader-rtl/releases).
2. Verify the checksum:
   ```sh
   sha256sum -c MdReaderRTL-<VERSION>-linux-x64.pacman.sha256
   ```
3. Install with `pacman`:
   ```sh
   sudo pacman -U ./MdReaderRTL-<VERSION>-linux-x64.pacman
   ```
4. Launch from your application menu (**Md Reader RTL**) or terminal (`md-reader-rtl path/to/file.md`) as a normal unprivileged user.

### Upgrade or remove (Arch Linux)

- **Upgrade**: download the newer `.pacman` package, verify its checksum, and run `sudo pacman -U ./MdReaderRTL-<NEW_VERSION>-linux-x64.pacman`. User settings and documents are preserved.
- **Remove**: `sudo pacman -R md-reader-rtl`. User settings and documents are left untouched.

## Build from source on Linux (x86_64)

Building the Arch `.pacman` package on Debian/Ubuntu requires `bsdtar` (`sudo apt install libarchive-tools`).

```sh
npm ci
npm ci --prefix desktop
npm test --prefix desktop
npm run build:linux --prefix desktop
```

## Troubleshooting

- **Do not run as root**: Electron enforces a sandboxed unprivileged user session. Always run `md-reader-rtl` as a regular user.
- **File associations**: Both packages install `/usr/share/applications/md-reader-rtl.desktop` and `/usr/share/mime/packages/md-reader-rtl.xml` for `.md` and `.markdown`. If your desktop environment caches entries, log out/in or run `update-desktop-database` / `update-mime-database`.
