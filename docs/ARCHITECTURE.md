# Architecture

```mermaid
flowchart LR
    Source[VS Code text document] --> Tokens[Markdown tokens]
    Tokens --> Render[Escaped and generated HTML]
    Render --> Webview[Reader webview]
    Webview --> SVG[Mermaid SVG image]
    Render --> Print[Local print HTML]
    SVG --> Print
```

- `src/extension.js` owns the editor lifecycle, commands, workspace settings, source navigation, and message exchange. It debounces source changes and caches the last render for each panel. Settings-only updates usually reuse the existing DOM.
- `src/render.js` owns markdown-it parsing, headings, and link/image token rendering. `direction.js`, `math.js`, and `extended-markdown.js` manage bidi, KaTeX, and extended Markdown.
- `src/policy.js`, `resources.js`, and `settings.js` validate messages, safe URLs, local resources, and reader settings.
- `src/shell.js` builds the initial webview. `media/viewer.js` handles toolbar and copy actions. `media/navigation.js` tracks headings and builds the text search index on demand.
- `media/diagrams.js` defers Mermaid until a diagram is near the viewport. It validates configuration, bounds work, and caches a limited number of SVG results. `media/diagram-svg.js` sanitizes SVG before the viewer uses it as an image.
- `src/print.js` writes a temporary local HTML page with the same renderer, typography and assets. Mermaid snapshots are passed as image data. The page opens in the default desktop browser and requests print once assets settle.
- `scripts/build.js` bundles the extension host and browser entry, splits the lazy Mermaid modules, copies WOFF2 fonts, and builds the license notice from the packaged dependencies.

See [Security](SECURITY.md) for the trust boundaries and [Performance](PERFORMANCE.md) for the baseline comparison.
