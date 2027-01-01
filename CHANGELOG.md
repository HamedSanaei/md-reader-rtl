# Changelog

## 0.3.1

- Added a dedicated 256x256 VS Code Marketplace icon while preserving the full-resolution source for Windows and Microsoft Store assets.
- Added scoped Visual Markdown Undo/Redo commands and editor menus, reusing the existing per-document history.
- Added x86_64 Debian and Arch Linux packages for the standalone reader, with install, launch, upgrade, uninstall, sandbox, and checksum verification.
- Added non-blocking update checks and notifications for VS Code and the standalone desktop app, while preserving Microsoft Store-managed updates.
- Improved native dropdown contrast in Dark mode, Files breadcrumb spacing and wrapping, and the accessible temporary reader zoom indicator.
- Removed unwanted white margins from application icons and regenerated the Windows ICO and Microsoft Store visual assets from the canonical source.

## 0.3.0

- Added lazy linked-document and folder trees, history, breadcrumbs, and heading navigation in VS Code and Windows desktop (#26).
- Added shared reader settings and responsive default, full-width and percentage layouts. Saved fixed pixel widths remain available (#27).
- Added the offline Dastkhat variable font, a live font preview, and optional installed-font presets for Kalameh and IRANYekan (#28).
- Localized the reader interface in ten languages with an automatic language setting and separate UI and document directions. Seven additional locales are marked as preview (#29).
- Synchronized Files with the active document and rejected stale tree actions. Added continuation for large branches and kept printed labels in the selected language.
- Refresh the visible linked tree after source edits, skip unavailable entries in reading history, and cancel PDF or print preparation when Mermaid output becomes stale.
- Added Windows Source editing with live preview, Save As, and protection for unsaved changes. VS Code Source uses its native editor beside the reader (#30).
- Added a lazy Visual Markdown editor for formatted text, lists, code and tables. Special syntax remains editable in Markdown source with the reader preview (#31).
- Added Visual round-trip checks, bounded Source fallback, and VS Code draft recovery for changes received before tab closure. Windows Save As creates a new file, and document refreshes retain drafts if the original file is replaced or redirected. Print and PDF require the preview of the latest accepted edit.
- Added bounded cross-block Visual-session Undo/Redo across ProseMirror, opaque source blocks, and block append/delete in VS Code and Windows desktop, with toolbar state indicators and shortcut hints (#31).
- Added a permanent Windows x64 installer link and matching checksum for stable GitHub releases (#25).
- Updated the Marketplace README overview with canonical GitHub repository links and extension-focused installation instructions (#34).
- Automated Visual Studio Marketplace publication on stable tagged releases via the reusable publish workflow with strict tag, main-ancestry, checksum, and idempotency checks (#35).

## 0.2.4

- Deferred loading of the Markdown renderer (`markdown-it`, KaTeX, Highlight.js) into a separate lazy-loaded bundle (`dist/render.js`), cutting empty-workspace Extension Host CPU usage during startup by ~97% while preserving automatic viewer opening, Edit Source, Text Editor preference, dirty-tab handling, and diff views (#21).
- Supported safe Mermaid initialization directives (`%%{init: ...}%%`) with a strict allowlist (`theme`, `flowchart.curve`, `flowchart.nodeSpacing`, `flowchart.rankSpacing`), fresh per-diagram configuration isolation, accessible warnings for ignored options, and fail-closed rejection for malformed, duplicate, oversized, frontmatter, or prototype-pollution inputs (#22).
- Added a standalone offline Windows desktop application under `desktop/` reusing the existing renderer, CSS, navigation, KaTeX, and Mermaid engines, packaged as `MdReaderRTL-0.2.4-win-x64-setup.exe` with Microsoft Store AppX packaging support.
- Extended CI and release workflows to verify and publish the Windows desktop installer alongside the versioned and latest VSIX packages.

## 0.2.3

- Added a permanent download link for the latest stable VSIX, with a SHA-256 checksum.
- Documented Marketplace installation and manual VSIX updates.

## 0.2.2

- Resized the Marketplace icon to meet the registry’s upload limit.
- Added a VSIX check for the packaged icon’s size.

## 0.2.1

- Changed the extension ID to `HamedSanaei.md-reader-rtl-hs`.
- Updated VSIX naming and release validation for the new identity.

## 0.2.0

- Render Mermaid diagrams offline with SVG export, accessible diagram descriptions, and a source fallback.
- Render KaTeX inline and display math. Add syntax highlighting, code copy, footnotes, and GitHub-style alerts.
- Improve nested RTL/LTR layout, heading IDs, mixed-script inline content, and wide tables.
- Add a collapsible outline, current-section tracking, and Persian, Arabic, and English search.
- Add Auto, Light, and Dark appearance, reading-width controls, and independent prose and code fonts.
- Restrict local assets and link schemes, and escape raw HTML.
- Preserve local images, typography, tables, math, and diagrams when printing to PDF.
- Verify the extension in a packaged VS Code profile and add repeatable tests and release workflows.

## 0.1.0

- Established the independent extension identity, branding, and attribution.
- Introduced the VS Code reader, automatic text direction, and bundled Vazirmatn.
