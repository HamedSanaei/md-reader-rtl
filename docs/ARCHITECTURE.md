# Architecture

## Current inherited architecture

```mermaid
flowchart TB
  Markdown["Markdown document"]
  Extension["VS Code extension host<br/>src/extension.js"]
  Renderer["Markdown renderer<br/>src/render.js + markdown-it"]
  Webview["Webview UI<br/>media/viewer.js"]
  Styles["Styles and fonts<br/>media/viewer.css"]
  Tests["Renderer and integration tests"]
  Markdown --> Extension
  Extension --> Renderer
  Renderer --> Webview
  Webview --> Styles
  Renderer --> Tests
```

### Extension host — `src/extension.js`
Owns the VS Code integration:
- Custom editor registration and tab behavior.
- Document change subscriptions and debounced refresh.
- Per-document Auto/RTL/LTR state and global font-size state.
- Local image/resource URI resolution.
- Internal and external link handling.
- Copy/print commands and Edit Source behavior.
- Webview HTML shell and Content Security Policy.

### Renderer — `src/render.js`
A pure Node-compatible module:
- Uses markdown-it and markdown-it-task-lists.
- Generates HTML from Markdown.
- Detects direction per top-level block.
- Generates stable heading IDs.
- Resolves relative image sources through an injected callback.

Keep this module independent from the VS Code API so it remains easy to test.

### Webview — `media/viewer.js` and `media/viewer.css`
Owns presentation and user interaction:
- Receives rendered HTML from the extension host.
- Updates the content area and toolbar.
- Handles font size and direction controls.
- Handles copy, links, print, and Edit Source messages.
- Uses the editor theme and bundled Vazirmatn font.

## Target rendering pipeline

```mermaid
flowchart TB
  Source["Markdown source"]
  Parse["markdown-it tokenization"]
  Plugins["Renderer plugins<br/>RTL, Mermaid, math, tables"]
  HTML["Safe HTML + render placeholders"]
  Webview["Webview rendering pipeline"]
  Mermaid["Locally bundled Mermaid"]
  KaTeX["Locally bundled KaTeX"]
  Output["Accessible document view"]
  Source --> Parse --> Plugins --> HTML --> Webview
  Webview --> Mermaid --> Output
  Webview --> KaTeX --> Output
```

The target pipeline must keep parsing testable and webview rendering deterministic. Mermaid and KaTeX assets must be bundled locally; no CDN dependency is allowed.

## Security boundaries

- Markdown and diagram source are untrusted.
- Keep a restrictive CSP in the webview.
- Do not enable arbitrary inline scripts or remote scripts.
- Render diagram output through a vetted/sanitized path.
- Keep local resource access restricted to the document and workspace roots required by the viewer.
- Do not transmit document content outside the user's machine.

## Design constraints

- Preserve standard Markdown code fences.
- Preserve existing VS Code diff behavior and Edit Source flow.
- Avoid blocking the extension host on large diagrams or documents.
- Debounce document updates and avoid duplicate rendering.
- Keep the packaged extension self-contained and offline-capable.
