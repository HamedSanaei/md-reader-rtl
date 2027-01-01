# Standalone Windows App (GitHub-only documentation)

Md Reader RTL also includes a standalone offline Windows desktop application built from this repository under `desktop/`. It is independent of Visual Studio Code and is not required by the VS Code extension.

## Install on Windows (x64)

1. Requires Windows 10 or Windows 11 (x64) — no Node.js, npm, or VS Code installation needed.
2. Download the [latest stable Windows x64 installer](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/MdReaderRTL-latest-win-x64-setup.exe) and its [SHA-256 checksum](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/MdReaderRTL-latest-win-x64-setup.exe.sha256), or choose a specific release on [GitHub Releases](https://github.com/HamedSanaei/md-reader-rtl/releases).
3. Verify the downloaded file's SHA-256 checksum against the published `.sha256` file. Direct GitHub Release installers are unsigned unless code-signing credentials are configured for a release.
4. Run the installer (installs per-user by default, registers `.md` and `.markdown` in **Open with** without changing your default app, and provides a clean uninstaller) and open any local Markdown file.

## Build and test from source (Windows x64)

```sh
npm ci --prefix desktop
npm test --prefix desktop
npm run build:nsis --prefix desktop
npm run test:packaged --prefix desktop
```

When updating the logo, edit the transparent [source PNG](../media/icon.png) and run `./desktop/scripts/generate-icons.ps1` from the repository root in PowerShell. The script generates the 256x256 VS Code Marketplace icon at media/marketplace-icon.png, plus the Windows icon and Microsoft Store images in `desktop/build/`. The wide and large tiles keep their blue background.
