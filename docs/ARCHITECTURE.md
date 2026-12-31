# Architecture

```mermaid
flowchart LR
    Source[VS Code or local Markdown file] --> Tokens[Lazy-loaded Markdown renderer]
    Tokens --> Render[Escaped and generated HTML]
    Render --> Webview[Shared reader UI]
    Webview --> SVG[Sanitized Mermaid SVG image]
    Render --> Print[Local print / PDF HTML]
    SVG --> Print
```

## VS Code extension

- `src/extension.js` owns the editor lifecycle, commands, workspace settings, source navigation, and message exchange. It activates with a lightweight host bundle (`dist/extension.js`, ~18 KB) and lazily loads `dist/render.js` on the first actual document render so empty-workspace startups never initialize Markdown-It, KaTeX, or Highlight.js.
- `src/render.js` owns markdown-it parsing, headings, and link/image token rendering. `direction.js`, `math.js`, and `extended-markdown.js` manage bidi, KaTeX, and extended Markdown.
- `src/policy.js`, `src/resources.js`, `src/settings.js`, and `src/diagram-policy.js` validate messages, safe URLs, local resources, reader settings, and Mermaid initialization directives.
- `src/shell.js` builds the initial HTML shell for both VS Code (`host: 'vscode'`) and desktop (`host: 'desktop'`). `media/viewer.js` handles toolbar, host message transport, and copy actions. `media/navigation.js` tracks headings and builds the text search index on demand.
- `media/diagrams.js` defers Mermaid until a diagram is near the viewport. It parses and strips `%%{init: ...}%%` directives through `src/diagram-policy.js`, constructs a fresh trusted Mermaid configuration per render so settings never leak between diagrams, bounds cache size, and renders sanitized SVG images through `media/diagram-svg.js`.
- `src/print.js` generates local print HTML with the same renderer, typography, and assets. Mermaid snapshots are embedded only as validated SVG image data URLs.
- `scripts/build.js` bundles `dist/extension.js`, `dist/render.js`, and `dist/diagrams.js`, splits lazy Mermaid chunks, copies WOFF2 fonts, and builds `dist/THIRD_PARTY_NOTICES.txt`.

## Standalone Windows desktop app (`desktop/`)

The desktop application lives in an isolated `desktop/` workspace with its own Electron and `electron-builder` manifest while reusing the single shared renderer, UI, styles, and offline bundles:

- `desktop/scripts/prepare-assets.js` runs root `scripts/build.js`, bundles `desktop/main.js` into `desktop/dist/main.js` (keeping `dist/render.js` lazily loaded), and stages the shared `media/` and `dist/` offline assets without duplicating source code.
- `desktop/main.js` owns Electron window lifecycle, native menus, file picker, drag-and-drop validation, live file reload watching, Notepad source launch, PDF/Print generation, and the restricted `mdreader://` custom protocol.
- `desktop/preload.js` exposes a frozen, narrow `window.MdReaderHost` bridge via `contextBridge` under `sandbox: true` and `contextIsolation: true`.
- `desktop/lib/security.js` enforces IPC sender/origin validation, local Markdown path checks (rejecting UNC/network paths and traversal), static asset allowlisting, network request blocking, and deterministic Microsoft Store version mapping.
- `desktop/lib/config.js` persists validated typography, appearance, and bounded per-file direction modes to `settings.json` in the user's local application data folder.

## Shared preferences and file navigation

- `src/settings.js` validates each preference for both hosts and resolves screen width and prose font. The webview applies the width to its grid column. The print builder selects embeddable fonts and sizes pages independently.
- `src/i18n.js` resolves the selected or host BCP 47 locale. It loads only the required offline catalogs. Document direction stays on the Markdown content element. Native VS Code contributions use `package.nls*.json`. See [Localization](LOCALIZATION.md).
- `src/file-navigation.js` maintains bounded history and lazy trees. The Markdown parser supplies plain-text labels and local links. Each host supplies document access and uses its existing navigation flow. VS Code reads open buffers when available. The Electron bridge transfers validated actions and opaque tree identifiers.
- Each window or editor group maintains a navigation session and a generation tied to its active document and root. Both hosts validate this context before acting on tree messages. The model caches up to four recent linked roots and uses bounded continuation pages for directory entries and links. A linked branch checks the open buffer version or on-disk metadata when requested. Desktop exports capture the approved localized render revision.

## Editing

- `src/editing.js` defines revisioned text changes and derives the smallest changed range in UTF-16 offsets. The host holds the save authority. VS Code applies it through `WorkspaceEdit`. Windows shares a session per canonical Markdown path and maps display offsets to the physical UTF-8 text to preserve the BOM and original line endings.
- The browser loads `dist/editor.js` after the first editing action. Source uses a native textarea on desktop. Visual defers its separate bundle until selected and uses ProseMirror for the currently edited Markdown block.
- Milkdown's plugin and serializer model is designed around a document-wide editor state. Direct ProseMirror lets Visual use the existing Markdown-It block ranges and keep original source outside the edited range, including special syntax and whitespace. An unsupported block opens in a source textarea while the existing renderer handles its preview. The build generates notices for the pinned ProseMirror dependencies.
- Visual reparses each proposed change, checks in-session source, line, and block budgets before adopting state or replacing the Visual surface, and compares supported ProseMirror nodes, attributes, marks and text. Empty leading or trailing editor paragraphs are placeholders. Other model changes, including cell line breaks and marks that cannot round-trip, are checked against the 512 Ki UTF-16 recovery bound before adoption and stay in the active editor for non-destructive recovery. Neighboring block boundaries are checked separately. Routine block switches reuse the existing ranges and inactive DOM.
- `src/visual-history.js` provides a small session-scoped history of host-accepted Visual source changes using forward and inverse minimal UTF-16 patches, content length/hash verification before replay, and strict bounds (100 groups and 1 MiB of combined patch text, evicting oldest whole groups). Visual toolbar Undo/Redo and Visual-focused shortcuts replay verified patches through the normal revisioned `editorEdit` pipeline and only advance the history stack after confirmed host acknowledgement. ProseMirror's local history is reserved solely for unwinding rejected/unrepresentable in-block edits so the two stacks never double-apply. External/native source changes, stale revisions, document navigation, and session resets invalidate incompatible history rather than replaying offsets against altered text; VS Code retains its native document undo/redo and save authority.
- VS Code receives sequenced draft snapshots even during an outstanding WorkspaceEdit, keeping recovery receipts separate from edit and save acknowledgements. Recovery slots are limited to 24 per extension host and four per document. Snapshots are held in memory until the native document reflects them or the user explicitly discards them. Copying a draft waits for an explicit host clipboard acknowledgement and never auto-discards recovery. Synchronization queries distinguish pending, completed, and stale host operations so lost acknowledgements can be recovered explicitly without resending edits or saves. The Viewer gates mode changes and exports on the acknowledged draft and its corresponding render. Save replies are tied to the request and revision.

See [Security](SECURITY.md) for the trust boundaries and [Performance](PERFORMANCE.md) for startup and rendering measurements.
