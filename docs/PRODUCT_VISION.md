# Product Vision

## One-line vision

Make technical Markdown documentation genuinely comfortable to read in Persian, Arabic, and mixed RTL/LTR languages—without compromising diagrams, code, math, or developer workflows.

## Problem

Most Markdown viewers are designed around left-to-right languages. Persian and Arabic documents often suffer from incorrect paragraph direction, broken punctuation, awkward mixed-language lines, difficult tables, and diagrams or mathematical expressions that are either unsupported or poorly integrated.

## Target users

- Software developers writing Persian or Arabic technical documentation.
- Engineering teams maintaining bilingual architecture and API documentation.
- Students and technical writers working with Markdown.
- Users of VS Code, VSCodium, Cursor, and compatible editors.

## Product principles

1. **RTL is first-class:** direction must be correct at paragraph and block level, not applied as a single page-wide hack.
2. **Technical content stays readable:** code, inline code, URLs, identifiers, tables, equations, and diagrams must remain legible.
3. **Offline by default:** rendering must not depend on third-party CDNs or send documents to external services.
4. **Native editor experience:** preserve VS Code tabs, diff views, Edit Source, workspace behavior, and familiar commands.
5. **Accessible and polished:** typography, contrast, keyboard use, responsive layouts, and print output matter.
6. **Safe rendering:** Markdown and diagram content are untrusted input; strict webview security must remain in place.

## Existing foundation

The inherited codebase already includes a VS Code custom editor, markdown-it rendering, per-block direction detection, Auto/RTL/LTR modes, Vazirmatn, relative image handling, internal links, task lists, copy, print, and Edit Source.

## Product goals

### Rendering
- Mermaid diagrams: flowcharts, sequence, class, state, entity-relationship, Gantt, pie, and other supported diagram types.
- Mathematical notation: inline and display math, with a locally bundled KaTeX renderer.
- Reliable Markdown tables with RTL-aware layout and alignment.
- Better support for blockquotes, nested lists, callouts/admonitions, footnotes, and long code blocks.
- Accurate inline bidirectional behavior for Persian mixed with English identifiers, numbers, punctuation, and URLs.

### Navigation and assets
- Resolve relative images and links from nested documents.
- Preserve heading anchors and support links between Markdown files.
- Provide a document outline/table of contents.
- Add in-document search for long documents.
- Handle missing or unsupported assets gracefully.

### Appearance and output
- High-quality Light and Dark themes, following the editor theme by default.
- Configurable font family, size, line height, and content width.
- Include Vazirmatn; allow system fonts and user-installed fonts without redistributing unlicensed fonts.
- Export/print to PDF while preserving RTL, fonts, images, diagrams, and equations.

### Quality and distribution
- Unit and integration test coverage for renderer and webview behavior.
- Performance tests for large documents.
- Automated VSIX packaging and release checks.
- Publish to Visual Studio Marketplace and Open VSX under the independent project identity.

## Non-goals

- Replacing the Markdown source editor.
- Becoming a general-purpose collaborative document platform.
- Sending document content to remote rendering services.
- Bundling proprietary fonts without explicit redistribution rights.
- Depending on external CDNs for core rendering.

## Success criteria

- A mixed Persian/English document renders with correct direction at paragraph level.
- Mermaid diagrams and math work offline in a packaged extension.
- Normal fenced code blocks remain unchanged.
- Print/PDF output visually matches the viewer.
- Large documents remain responsive.
- No known regression to diff views, Edit Source, or standard VS Code editing workflows.
