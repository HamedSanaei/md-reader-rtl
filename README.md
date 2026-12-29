# Md Reader RTL

A Markdown reader for Persian, Arabic, English, and mixed-direction technical documents — available both as a desktop VS Code extension and as a standalone offline Windows application. It renders Mermaid diagrams and KaTeX equations locally and keeps code, tables, and text readable in RTL documents.

| Light | Dark |
| --- | --- |
| ![Light theme showing a Persian guide, Mermaid diagram, and RTL table](media/screenshots/light.png) | ![Dark theme showing the same guide in VS Code](media/screenshots/dark.png) |

## Install

### Visual Studio Code extension

Use desktop VS Code 1.90 or later. [Install from Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=HamedSanaei.md-reader-rtl-hs) to receive updates through VS Code when auto-update is enabled.

For manual installation, download the [latest stable VSIX](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/md-reader-rtl-hs-latest.vsix) or choose a specific version from [GitHub Releases](https://github.com/HamedSanaei/md-reader-rtl/releases). Select **Extensions → … → Install from VSIX** and choose the downloaded file. You can also run:

```sh
code --install-extension md-reader-rtl-hs-latest.vsix
```

For a manually installed VSIX, download and install a newer package yourself when a GitHub release is available. VS Code disables auto-update by default for VSIX installations.

The extension ID is `HamedSanaei.md-reader-rtl-hs`. VS Code treats 0.2.1+ packages as a separate extension from the 0.2.0 preview. If both are installed, disable the earlier preview to avoid competing for Markdown tabs.

Open a `.md` or `.markdown` file, or run **Md Reader RTL: Open in Viewer** from the Command Palette. **Edit Source** opens the Markdown beside the reader. Set `mdReaderRtl.openByDefault` to `false` to default to the text editor.

### Standalone Windows app

Download `MdReaderRTL-0.2.4-win-x64-setup.exe` (and verify its `.sha256` checksum) from [GitHub Releases](https://github.com/HamedSanaei/md-reader-rtl/releases).

- Runs offline on Windows 10 and Windows 11 (x64) without Node.js, npm, or VS Code installed.
- Installs per-user by default, registers `.md` and `.markdown` in **Open with** without taking over your existing default app, and provides a clean uninstaller.
- Supports File Picker (`Ctrl+O`), drag-and-drop, Explorer/command-line opening (including Persian paths and spaces), Auto/RTL/LTR reading modes, System/Light/Dark appearance, outline, multilingual Find, SVG export, Print, Save as PDF (`Ctrl+Shift+P`), and **Edit Source** (opens in Windows Notepad).

## What you can do

- Browse linked Markdown documents and local folders in the Files sidebar alongside the outline.
- Pick the interface language, responsive document width, and prose font in the reader settings.
- Read with Vazirmatn or Dastkhat offline, or select an installed font. Adjust type size and line height in the same settings.
- Read mixed-direction prose with automatic detection or choose RTL or LTR per document.
- Render Mermaid and KaTeX offline, with safe visual Mermaid initialization directives (`theme`, `flowchart.curve`, `flowchart.nodeSpacing`, `flowchart.rankSpacing`), SVG downloads, and readable source fallback for invalid input.
- Read syntax-highlighted code, task lists, tables, GitHub-style alerts, footnotes, and YAML frontmatter.
- Jump between headings with **Outline**. Use **Find** to search in Persian, Arabic, and English.
- Select **Print** or **Save PDF** to print or save a local PDF with preserved fonts, direction, images, math, and diagrams.

[Persian reader screenshot](media/screenshots/reader-fa.png) · [English settings screenshot](media/screenshots/settings-en.png)

[User guide](docs/USER_GUIDE.md) · [Markdown syntax](docs/MARKDOWN.md) · [Settings](docs/USER_GUIDE.md#settings) · [Troubleshooting](docs/USER_GUIDE.md#troubleshooting)

## Development

Use Node.js 24 or newer and npm.

```sh
npm ci
npm test
npm run package
npm run test:vsix
npm run test:integration -- --packaged
```

To build and test the standalone Windows desktop app (on Windows x64):

```sh
npm ci --prefix desktop
npm test --prefix desktop
npm run build:nsis --prefix desktop
npm run test:packaged --prefix desktop
```

See the [developer guide](CONTRIBUTING.md), [architecture](docs/ARCHITECTURE.md), [security](docs/SECURITY.md), [performance](docs/PERFORMANCE.md), and [release guide](docs/PUBLISHING.md).

Md Reader RTL is an independent derivative of [HiTLandco/hit-mdviewer](https://github.com/HiTLandco/hit-mdviewer). The upstream MIT copyright and Vazirmatn font notice are retained. [License](LICENSE) · [Third-party notices](NOTICE.md)
