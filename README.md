# Md Reader RTL

A polished Markdown viewer for **Persian, Arabic, and bilingual technical documents** in VS Code and compatible editors.

Md Reader RTL aims to make Markdown documentation feel native in RTL languages without sacrificing the developer experience: automatic paragraph direction, readable code, technical diagrams, mathematical notation, reliable assets, and print-ready output.

> This project is an independent derivative of [HiTLandco/hit-mdviewer](https://github.com/HiTLandco/hit-mdviewer), distributed under the MIT License. It is not affiliated with or endorsed by HiT Land. See [NOTICE.md](NOTICE.md) and [LICENSE](LICENSE).

## Current baseline

The initial codebase already provides:
- A custom Markdown editor/viewer inside VS Code.
- Automatic RTL/LTR direction detection per top-level content block.
- Manual Auto / RTL / LTR modes.
- Vazirmatn font bundled under its SIL Open Font License.
- Heading anchors, task lists, relative image resolution, internal links, copy, print, and Edit Source.
- A Markdown renderer that can be tested independently of VS Code.

## Product goals

The roadmap is to add:
1. Mermaid diagrams (flowcharts, sequence diagrams, class diagrams, state diagrams, ER diagrams, and more).
2. Mathematical notation using KaTeX or an equivalent locally bundled renderer.
3. Robust mixed Persian/English bidirectional text behavior.
4. High-quality Persian and bilingual tables.
5. Reliable local images, links, and anchors.
6. PDF export that preserves RTL, fonts, images, diagrams, and equations.
7. Light and dark themes with accessible contrast.
8. Configurable Persian/Arabic font families and typography.
9. A table of contents, document outline, and in-document search.
10. Automated testing, packaging, and release to Visual Studio Marketplace and Open VSX.

See [Product Vision](docs/PRODUCT_VISION.md), [Architecture](docs/ARCHITECTURE.md), and [Roadmap](docs/ROADMAP.md).

## Development

Requirements:
- Node.js 20 or later (the build currently targets Node 18-compatible extension output).
- npm.
- VS Code for integration testing.

Install dependencies:

```bash
npm ci
```

Run renderer tests:

```bash
npm run test:render
```

Build:

```bash
npm run build
```

Package a VS Code extension:

```bash
npm run package
```

The packaged VSIX is written to `release/`.

## Repository workflow

- `origin` is the independent Md Reader RTL repository.
- `upstream` tracks the original MIT-licensed project.
- See [AGENTS.md](AGENTS.md) for coding-agent instructions and security constraints.
- See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## License

The extension code is licensed under MIT. The original upstream copyright notice is retained in [LICENSE](LICENSE). The bundled Vazirmatn font is separately licensed under SIL Open Font License; see `media/fonts/OFL.txt`.
