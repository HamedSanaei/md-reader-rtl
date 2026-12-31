# Md Reader RTL

A Visual Studio Code Markdown reader and editor for Persian, Arabic, English, and mixed-direction technical documents. It renders Mermaid diagrams and KaTeX equations locally and keeps code, tables, and prose readable in RTL documents.

**Source code & documentation:** [github.com/HamedSanaei/md-reader-rtl](https://github.com/HamedSanaei/md-reader-rtl) · [Releases](https://github.com/HamedSanaei/md-reader-rtl/releases) · [Issues](https://github.com/HamedSanaei/md-reader-rtl/issues)

| Light | Dark |
| --- | --- |
| ![Light theme showing a Persian guide, Mermaid diagram, and RTL table](media/screenshots/light.png) | ![Dark theme showing the same guide in VS Code](media/screenshots/dark.png) |

## Install

Use desktop Visual Studio Code 1.90 or later. [Install from Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=HamedSanaei.md-reader-rtl-hs) to receive updates through VS Code when auto-update is enabled.

For manual installation, download the [latest stable VSIX](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/md-reader-rtl-hs-latest.vsix) ([SHA-256 checksum](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/md-reader-rtl-hs-latest.vsix.sha256)) or choose a specific version from [GitHub Releases](https://github.com/HamedSanaei/md-reader-rtl/releases). Select **Extensions → … → Install from VSIX** and choose the downloaded file. You can also run:

```sh
code --install-extension md-reader-rtl-hs-latest.vsix
```

For a manually installed VSIX, download and install a newer package yourself when a GitHub release is available. VS Code disables auto-update by default for VSIX installations.

The extension ID is `HamedSanaei.md-reader-rtl-hs`. VS Code treats 0.2.1+ packages as a separate extension from the 0.2.0 preview. If both are installed, disable the earlier preview to avoid competing for Markdown tabs.

Open a `.md` or `.markdown` file, or run **Md Reader RTL: Open in Viewer** from the Command Palette. Use **Visual** for in-place formatted Markdown editing, or **Edit Source** to open the Markdown beside the reader in VS Code's native text editor. Set `mdReaderRtl.openByDefault` to `false` to default to the text editor.

## What you can do

- Browse linked Markdown documents and local folders in the Files sidebar alongside the outline.
- Pick the interface language, responsive document width, and prose font in the reader settings.
- Read with Vazirmatn or Dastkhat offline, or select an installed font. Adjust type size and line height in the same settings.
- Read mixed-direction prose with automatic detection or choose RTL or LTR per document.
- Edit Markdown in place with **Visual** mode, or open VS Code's native text editor beside the reader with **Edit Source**, while preserving untouched syntax and offline safety.
- Render Mermaid and KaTeX offline, with safe visual Mermaid initialization directives (`theme`, `flowchart.curve`, `flowchart.nodeSpacing`, `flowchart.rankSpacing`), SVG downloads, and readable source fallback for invalid input.
- Read syntax-highlighted code, task lists, tables, GitHub-style alerts, footnotes, and YAML frontmatter.
- Jump between headings with **Outline**. Use **Find** to search in Persian, Arabic, and English.
- Select **Print** to print or save a local PDF via your browser with preserved fonts, direction, images, math, and diagrams.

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

See the [developer guide](CONTRIBUTING.md), [architecture](docs/ARCHITECTURE.md), [security](docs/SECURITY.md), [performance](docs/PERFORMANCE.md), and [release guide](docs/PUBLISHING.md).

Md Reader RTL is an independent derivative of [HiTLandco/hit-mdviewer](https://github.com/HiTLandco/hit-mdviewer). The upstream MIT copyright and Vazirmatn font notice are retained. [License](LICENSE) · [Third-party notices](NOTICE.md)
