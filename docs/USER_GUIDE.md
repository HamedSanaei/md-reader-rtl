# User guide

Open Markdown in desktop VS Code and choose **Md Reader RTL: Open in Viewer** when needed. Use **Auto**, **RTL**, or **LTR** to control prose direction. The setting is saved per document. **Edit Source** opens text beside the reader.

## Outline and search

- **Outline** shows heading levels and tracks your reading position. Choose a heading to jump. Tab moves through controls and links. In the outline, use Up, Down, Home, and End to move between entries.
- **Find** or **Ctrl+F** (**Cmd+F** on macOS) opens text search when the preview has focus. Enter moves to the next match, Shift+Enter moves back, and Escape closes search. Search matches Persian and Arabic variants of kaf and yeh and normalizes Arabic and Persian digits.
- Search covers visible prose and code, including text split across inline formatting. Diagram labels and rendered equations are outside the text index.

## Local assets

Use relative links such as `../setup.md#پیکربندی` and images such as `![تصویر](<assets/نمونه اول.png>)`. Paths may use spaces, URL encoding, and non-Latin names. For Markdown links, a heading fragment opens that section in the reader. A fragment such as `#L15` opens line 15 in the source editor.

Documents inside a workspace can refer to assets within the same workspace folder. Standalone files use the document's folder. Missing, remote, or unsupported images display their alt text in an unavailable-image label. Use PNG, JPEG, WebP, GIF, AVIF, BMP, or ICO for embedded images.

## Settings

Search VS Code Settings for **Md Reader RTL**.

| Setting | Default | Values |
| --- | --- | --- |
| `mdReaderRtl.openByDefault` | On | Automatically open clean Markdown text tabs in the reader |
| `mdReaderRtl.appearance` | Auto | `auto`, `light`, or `dark`. A VS Code High Contrast theme takes priority. |
| `mdReaderRtl.fontFamily` | Bundled Vazirmatn | Comma-separated installed fonts and generic CSS font family names, e.g. `Noto Sans Arabic, Tahoma, sans-serif` |
| `mdReaderRtl.fontSize` | 17 px | 12–32 px, also adjustable with A− and A+ |
| `mdReaderRtl.lineHeight` | 1.85 | 1.2–2.8 |
| `mdReaderRtl.documentWidth` | 940 px | 360–1800 px. Narrow panes use the available width. |
| `mdReaderRtl.codeFontFamily` | VS Code editor monospace | Independent installed font list, e.g. `Cascadia Code, Consolas, monospace` |

## Print and save a PDF

1. Finish any source edits and wait for the viewer to refresh.
2. Choose **Print**. The extension renders the diagrams and opens a local HTML page in your default browser.
3. In the print dialog, select your printer or **Save as PDF**. Use landscape or adjust the scale for exceptionally wide tables. Select browser headers and footers if you want page numbers.
4. If the dialog does not open automatically, use Ctrl+P or Cmd+P in the browser tab.

Print uses light paper colors and the current type size, direction and fonts. Table cells and long code lines wrap for pagination. Browser defaults determine paper size. Available local assets are loaded directly from disk.

## Troubleshooting

- If a link or image is unavailable, check its path and the workspace folder boundary. Windows network shares are excluded from asset resolution.
- If a diagram shows its source, check the language fence and Mermaid syntax. Use the bundled diagram types and remove configuration directives from the fence.
- If an equation shows its source, check the delimiters and KaTeX command support.
- If print shows a missing image, reopen the Markdown from its local folder and confirm the image still exists.
- If another Markdown preview extension changes which tab opens, use **Open in Viewer** explicitly or switch off automatic opening in one of the extensions.
