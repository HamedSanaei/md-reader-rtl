# Md Reader RTL

A Markdown reader for Persian, Arabic, English, and mixed-direction technical documents in desktop VS Code. It renders Mermaid diagrams and KaTeX equations locally and keeps code, tables, and text readable in RTL documents.

| Light | Dark |
| --- | --- |
| ![Light theme showing a Persian guide, Mermaid diagram, and RTL table](media/screenshots/light.png) | ![Dark theme showing the same guide in VS Code](media/screenshots/dark.png) |

## Install

Use desktop VS Code 1.90 or later. [Install from Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=HamedSanaei.md-reader-rtl-hs) to receive updates through VS Code when auto-update is enabled.

For manual installation, download the [latest stable VSIX](https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/md-reader-rtl-hs-latest.vsix) or choose a specific version from [GitHub Releases](https://github.com/HamedSanaei/md-reader-rtl/releases). Select **Extensions → … → Install from VSIX** and choose the downloaded file. You can also run:

```sh
code --install-extension md-reader-rtl-hs-latest.vsix
```

For a manually installed VSIX, download and install a newer package yourself when a GitHub release is available. VS Code disables auto-update by default for VSIX installations.

The extension ID is `HamedSanaei.md-reader-rtl-hs`. VS Code treats the 0.2.1 package as a separate extension from the 0.2.0 preview. If both are installed, disable the earlier preview to avoid competing for Markdown tabs.

Open a `.md` or `.markdown` file, or run **Md Reader RTL: Open in Viewer** from the Command Palette. **Edit Source** opens the Markdown beside the reader. Set `mdReaderRtl.openByDefault` to `false` to default to the text editor.

## What you can do

- Read mixed-direction prose with automatic detection or choose RTL or LTR per document.
- Render Mermaid and KaTeX offline, with SVG downloads for diagrams and readable source for invalid input.
- Read syntax-highlighted code, task lists, tables, GitHub-style alerts, footnotes, and YAML frontmatter.
- Jump between headings with **Outline**. Use **Find** to search in Persian, Arabic, and English.
- Use bundled Vazirmatn, your own fonts, and adjustable type size, line height, and reading width. The default theme follows VS Code, including High Contrast.
- Select **Print** to print or save a local PDF from the desktop browser.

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

See the [developer guide](CONTRIBUTING.md), [architecture](docs/ARCHITECTURE.md), [security](docs/SECURITY.md), and [release guide](docs/PUBLISHING.md).

Md Reader RTL is an independent derivative of [HiTLandco/hit-mdviewer](https://github.com/HiTLandco/hit-mdviewer). The upstream MIT copyright and Vazirmatn font notice are retained. [License](LICENSE) · [Third-party notices](NOTICE.md)
