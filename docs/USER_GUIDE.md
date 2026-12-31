# User guide

Open Markdown in desktop VS Code (or the standalone Windows app) and choose **Md Reader RTL: Open in Viewer** when needed. Use **Auto**, **RTL**, or **LTR** to control prose direction. The setting is saved per document.

## Edit Markdown

- **Reader** opens by default. **Edit Source** in VS Code opens its native Markdown editor beside the live preview. VS Code manages saving, undo, autosave, recovery, and source differences.
- In the Windows app, choose **Source** to edit Markdown in place. Turn on **Live preview** to see unsaved changes alongside it. Use **Save** (`Ctrl+S`) or **Save As** (`Ctrl+Shift+S`). Save As creates a new file. If its name is taken, choose a different name. **File → Edit in Notepad** is also available.
- Choose **Visual** in either app and click a block to edit its formatted text. Use the toolbar for headings, emphasis, lists, links, local images, fenced code, and tables. **Add a block** appends content at the end.
- Visual **Undo** (`Ctrl+Z` / `Cmd+Z`) and **Redo** (`Ctrl+Y` / `Ctrl+Shift+Z` / `Cmd+Shift+Z`) work across blocks within the active Visual document session — including opaque source-block edits, formatting, tables, and appended or deleted blocks — bounded to 100 edit groups and 1 MiB of patch text. Consecutive typing and IME compositions are grouped cleanly. Visual history is session-scoped (not persisted across restarts) and resets if external or native source edits change the document out from under it. In VS Code, the native Markdown text editor retains its own native document undo/redo and save authority for accepted edits.
- Choose **Edit the source of this block** for Mermaid, math, frontmatter, footnotes, alerts, raw HTML, and other special syntax. If a Visual change cannot be represented faithfully, the preview keeps the accepted Markdown and the editor offers non-destructive **Copy draft**, **Open Source**, and explicit **Load current text** actions without prematurely discarding recovery. Visual enforces its 128 Ki UTF-16 code-unit, 8,192 line-start, and 512 block limits throughout the session (and bounds rejected-model recovery to 512 Ki UTF-16 code units); individual blocks over 32 Ki UTF-16 code units use Source, and over-budget explicit Source edits transition safely to Source with their full text.
- When reopening a VS Code tab with a recovered Visual draft, open it in a separate untitled tab, copy it, or discard it. Recovery covers changes received by the extension host in the current session, and the editor indicates whether a snapshot is awaiting confirmation, retained, or failed. Restarting the host clears these snapshots. If an edit or save acknowledgement is delayed or lost, choose **Retry synchronization** to query the host without duplicating the edit or save. VS Code's native recovery still applies to accepted edits. New editing labels can fall back to English in preview languages.
- If Windows reports that the file changed on disk, use **Save As** to keep the draft alongside the externally edited original. If another view changed the document while you typed, copy your draft before choosing **Load current text**. Windows prompts before closing an editor or navigating away from an unsaved draft.

## Standalone Windows app

- Choose **Open** (`Ctrl+O`), drag and drop a `.md` or `.markdown` file onto the window, or right-click a Markdown file in File Explorer and choose **Open with → Md Reader RTL**.
- Paths containing Persian/Arabic characters and spaces are supported.
- **Appearance** supports **System theme** (follows Windows Light/Dark live), **Light**, and **Dark**.
- **Print** (`Ctrl+P`) prints directly; **Save PDF** (`Ctrl+Shift+P`) exports an A4 PDF with bundled fonts, images, math, and Mermaid diagrams.
- Edits saved externally (for example in Notepad) reload automatically in the open reader window.
- Preferences are stored locally in `%APPDATA%\md-reader-rtl-desktop\settings.json`.

## Files, outline, and search

- **Files → Linked documents** lists local Markdown links. Expand a linked file to inspect its own links. Relative paths distinguish files with matching names. A link with a heading fragment jumps to that heading.
- **Files → Folder tree** browses the containing workspace or standalone file's folder. On Windows desktop, choose a different local folder with **Choose Markdown folder**. **Expand current file location** opens the ancestors of the active file. Folder breadcrumbs open the corresponding branch.
- Back and Forward follow available documents in reading history, including heading fragments. The visible linked tree updates after source edits. Open branches remain available when revisiting recent documents. Use **Show more** on a branch to continue through large folders or link lists. A branch loads up to 80 results at a time. Linked documents are checked within the first 384 KiB and up to 900 Markdown links. **Expand current file location** can reach the active file before its page is loaded. **Refresh tree** reloads the current tree. Use Tab to reach branch and file buttons, then Enter or Space to activate them. Escape closes the sidebar.

- **Outline** shows heading levels and tracks your reading position. Choose a heading to jump. Tab moves through controls and links. In the outline, use Up, Down, Home, and End to move between entries.
- **Find** or **Ctrl+F** (**Cmd+F** on macOS) opens text search when the preview has focus. Enter moves to the next match, Shift+Enter moves back, and Escape closes search. Search matches Persian and Arabic variants of kaf and yeh and normalizes Arabic and Persian digits.
- Search covers visible prose and code, including text split across inline formatting. Diagram labels and rendered equations are outside the text index.

## Local assets

Use relative links such as `../setup.md#پیکربندی` and images such as `![تصویر](<assets/نمونه اول.png>)`. Paths may use spaces, URL encoding, and non-Latin names. For Markdown links, a heading fragment opens that section in the reader. In VS Code, a fragment such as `#L15` opens line 15 in the source editor.

Documents inside a VS Code workspace can refer to assets within the same workspace folder. Standalone files (in VS Code and the Windows app) use the document's folder. Missing, remote, or unsupported images display their alt text in an unavailable-image label. Use PNG, JPEG, WebP, GIF, AVIF, BMP, or ICO for embedded images.

## Settings

Open **Settings** in the reader toolbar. Both hosts apply changes immediately and save them in their usual configuration. VS Code also exposes these preferences under **Md Reader RTL** in Settings.

**Document width** starts at a 940 px maximum and shrinks to fit narrow panes. Full width and custom percentages use the available reading column after the sidebar. Use the percentage input or slider to pick 10–100%. Saved pixel widths remain active in Legacy mode. **Reset to Default** restores 940 px.

**Prose font** lets you preview Vazirmatn, Dastkhat, the system font, or an installed font. Dastkhat and Vazirmatn work offline. Kalameh and IRANYekan require a locally installed licensed copy. When the requested font is unavailable, the reader falls back to Vazirmatn. Code fonts are independent.

**Language** controls the toolbar, settings, menus, and reader messages. Automatic follows VS Code or Windows. English, Persian and Arabic are the primary locales. Urdu, Pashto, Kurdish Sorani, Arabic-script Sindhi, Uyghur, Arabic-script Kashmiri and Dhivehi are available offline as preview translations pending independent language review. The document uses its own Auto/RTL/LTR setting. Native VS Code contributions follow the active VS Code display language.

| Setting | Default | Values |
| --- | --- | --- |
| `mdReaderRtl.openByDefault` | On | Automatically open clean Markdown text tabs in the reader |
| `mdReaderRtl.appearance` | Auto | `auto`, `light`, or `dark`. A VS Code High Contrast theme takes priority. |
| `mdReaderRtl.fontFamily` | Bundled Vazirmatn | Comma-separated installed fonts and generic CSS font family names, e.g. `Noto Sans Arabic, Tahoma, sans-serif` |
| `mdReaderRtl.fontSize` | 17 px | 12–32 px, also adjustable with A− and A+ |
| `mdReaderRtl.lineHeight` | 1.85 | 1.2–2.8 |
| `mdReaderRtl.documentWidth` | 940 px | Legacy and fixed modes accept 360–1800 px. |
| `mdReaderRtl.widthMode` / `mdReaderRtl.widthPercent` | Legacy / 80% | Saved pixels, 940 px default, fixed pixels, full width, or 10–100% of the reading column. |
| `mdReaderRtl.fontPreset` | Legacy | Preserve the previously selected font, or pick a bundled, system, or installed font. |
| `mdReaderRtl.language` | Automatic | Use the host UI locale or an explicitly selected language. |
| `mdReaderRtl.fileNavigation` | Linked documents | Switch between document links and the folder tree. |
| `mdReaderRtl.codeFontFamily` | VS Code editor monospace | Independent installed font list, e.g. `Cascadia Code, Consolas, monospace` |

## Print and save a PDF

1. Finish editing and wait for the preview to refresh. If Print or Save PDF asks you to retry, wait for the preview of your latest accepted edit.
2. In VS Code, choose **Print** to open a local HTML page in your default browser and pick your printer or **Save as PDF**. In the standalone Windows app, choose **Print** (`Ctrl+P`) or **Save PDF** (`Ctrl+Shift+P`).
3. Print uses light paper colors, the current type size and direction, and the page size picked for export. Document prose uses Vazirmatn or Dastkhat for export. Source code uses the export monospace font, and Mermaid uses its own embeddable font. Table cells and long code lines wrap for pagination.

## Troubleshooting

- If a link or image is unavailable, check its path and folder boundary. Windows network shares (UNC paths) are excluded from asset resolution.
- If a diagram shows its source, check the language fence, Mermaid syntax, and ensure any `%%{init: {...}}%%` directive uses valid JSON on its own line. Unsupported configuration keys are ignored with a note below the diagram.
- If an equation shows its source, check the delimiters and KaTeX command support.
- If print shows a missing image, reopen the Markdown from its local folder and confirm the image still exists.
- If another Markdown preview extension changes which tab opens in VS Code, use **Open in Viewer** explicitly or switch off automatic opening in one of the extensions.
