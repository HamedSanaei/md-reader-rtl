# Performance

## VS Code startup and lazy activation (Issue #21)

In v0.2.3, `src/extension.js` eagerly imported `./render`, bundling `markdown-it`, KaTeX, and Highlight.js directly into `dist/extension.js` (558.42 KB). Even when VS Code activated the extension on `onStartupFinished` in an empty workspace with no Markdown viewer open, V8 parsed and initialized the full renderer dependency graph.

Starting in v0.2.4, `src/extension.js` lazily loads `./render` on the first actual document render, and `scripts/build.js` splits the renderer into a separate `dist/render.js` bundle (`dist/extension.js` shrinks from **571,819 bytes** to **18–23 KB**).

### Cold Extension Host measurements (clean VS Code profiles, Windows x64, VS Code 1.151.1)

Measured across 3 repeated cold runs per configuration using isolated `--user-data-dir` and `--extensions-dir` profiles, Extension Host trace logs (`ExtensionService#loadModule` to `_callActivateOptional`), and Node `inspector` CPU profiles:

| Configuration | Workspace | Median `loadModule → activate` | Median Extension Host CPU in extension | Renderer loaded at startup | Unresponsive host events |
| --- | --- | ---: | ---: | --- | ---: |
| Control (extension absent) | Empty | — | 0.00 ms | — | 0 |
| Control (extension absent) | Open Markdown tab | — | 0.00 ms | — | 0 |
| Baseline v0.2.3 VSIX | Empty (`onStartupFinished`) | 262 ms (209–268 ms) | **129.63 ms** (119.92–133.11 ms) | Yes (eager) | 0 |
| Lazy v0.2.4 VSIX | Empty (`onStartupFinished`) | 188 ms (129–190 ms) | **3.22 ms** (2.86–5.60 ms) | **No** | 0 |
| Baseline v0.2.3 VSIX | Open Markdown tab (`onLanguage:markdown`) | 1017 ms (838–1700 ms) | 0.00 ms* | Yes (eager) | 0 |
| Lazy v0.2.4 VSIX | Open Markdown tab (`onLanguage:markdown`) | **285 ms** (239–469 ms) | 0.00 ms* | Loaded on first render | 0 |

\*In the open-Markdown-tab scenario, VS Code activates the extension on `onLanguage:markdown` before the test harness attaches the CPU profiler; `loadModule → activate` wall time reflects the trace log timestamps during startup.

**Attribution note**: Zero Extension Host unresponsive events were observed across all 18 clean-profile runs (control, v0.2.3, and v0.2.4). The 2.45 s and 3.22 s stalls reported in the user's multi-extension startup log (#21) cannot be attributed solely to Md Reader RTL without an extension-specific profile from that environment. However, eager initialization of the 558 KB renderer bundle caused a reproducible ~130 ms CPU / ~262 ms startup overhead on empty workspaces, which lazy loading reduces by **97.5% in Extension Host CPU**.

### Cold Node module initialization (7 runs per case, Node v26.13.1, Windows x64)

| Build | Entry bundle size | Median `require + activate` (no render) | Heap delta (no render) | Median first render (including lazy load) |
| --- | ---: | ---: | ---: | ---: |
| Baseline v0.2.3 (`dist/extension.js`) | 571,819 bytes | 103.62 ms | 5.41 MiB | 43.91 ms (renderer already loaded) |
| Lazy v0.2.4 (`dist/extension.js` + `dist/render.js`) | 18,156 bytes + 555,228 bytes | **23.20 ms** | **1.47 MiB** | 197.77 ms (includes lazy load + first parse) |

## Large-document renderer benchmark

The generated fixture contains 1,100 headings, 12,633 lines, 1,100 tables, 367 code blocks, 55 image references, 11 Mermaid fences, and 1,100 inline equations (265,919 source bytes). Each run warms the renderer three times, then takes seven measurements with explicit garbage collection before each:

| Renderer / Environment | Median render | Median heap increase during render | Output HTML |
| --- | ---: | ---: | ---: |
| Foundation `43f06b2` (Node 26.3.0, Windows x64, prior run) | 104.47 ms | 34.02 MiB | 593,935 bytes |
| Feature renderer with per-document KaTeX cache (Node 26.3.0, Windows x64, prior run) | 157.97 ms | 29.15 MiB | 2,036,723 bytes |
| `main` `d754ca4` / v0.2.3 (Node 26.13.1, Windows x64, same-environment control) | 222.48 ms | 29.20 MiB | 2,036,723 bytes |
| v0.2.4 renderer (Node 26.13.1, Windows x64, same-environment comparison) | 210.30 ms | 29.18 MiB | 2,036,723 bytes |

Run `npm run benchmark` (`node --expose-gc scripts/benchmark.js`). Live typing is debounced, theme and typography changes reuse rendered HTML, search indexing is deferred until Find is used, and Mermaid loads lazily when a diagram nears the viewport.

## Standalone Windows desktop app (v0.2.4, Electron 45.8.2, Windows x64)

Measured against the packaged x64 application (`desktop/release/win-unpacked/Md Reader RTL.exe` and cleanly installed via `MdReaderRTL-0.2.4-win-x64-setup.exe`):

| Metric | Measured value |
| --- | ---: |
| Offline NSIS installer (`MdReaderRTL-0.2.4-win-x64-setup.exe`) | 118.18 MiB (123,918,429 bytes) |
| Empty-state launch to visible UI | 742–844 ms |
| Document launch (Persian path + spaces, full bilingual fixture) | 655–807 ms |
| Main process RSS (active document with 4 Mermaid figures + PDF export) | 138.1–139.1 MiB |
| Total working set across Electron processes (4 processes) | 542.4–542.5 MiB |

## v0.3.0 comparison

The Windows x64 comparison used the installed v0.2.4 baseline and the v0.3.0 packaged executable, both with Electron 45.8.2. Desktop values are medians across five alternating runs per scenario using isolated profiles. The document case opened the same bilingual fixture and sampled memory and cumulative CPU after the first Mermaid diagram appeared. The CPU total includes browser, renderer and other Electron processes.

| Desktop metric | v0.2.4 | v0.3.0 |
| --- | ---: | ---: |
| Launch to visible empty state | 501.26 ms | 509.42 ms |
| Launch to visible document | 649.69 ms | 697.60 ms |
| Main-process RSS, open document | 126.15 MiB | 126.37 MiB |
| Total working set, open document | 443.07 MiB | 444.17 MiB |
| Cumulative CPU, empty state | 1,034 ms | 1,091 ms |
| Cumulative CPU, open document and first diagram | 1,965 ms | 2,151 ms |
| NSIS x64 installer | 118.08 MiB | 118.25 MiB |

The iteration deferred file navigation module initialization and reused the selected locale when building native menus. The median empty-state launch was 8 ms slower than v0.2.4. Document launch was 48 ms slower. The desktop measurements cover the whole app and do not isolate the remaining first-document difference.

The cold Extension Host probe uses nine new Node 26.3.0 processes per build and measures `require + activate` with the VS Code API stubbed. The Markdown renderer stayed unloaded in every probe. The paired renderer benchmark uses the two built render bundles, 1,100 sections, three warm-ups and seven timed iterations.

| Extension metric | v0.2.4 | v0.3.0 |
| --- | ---: | ---: |
| Cold module load and activation | 26.09 ms | 25.98 ms |
| Cold probe CPU time | 31 ms | 31 ms |
| Cold probe heap delta | 1.49 MiB | 1.54 MiB |
| Cold probe RSS delta | 3.01 MiB | 3.01 MiB |
| Extension entry bundle | 23,287 bytes | 39,401 bytes |
| Renderer bundle | 555,228 bytes | 556,795 bytes |
| Render time | 115.80 ms | 119.51 ms |
| Render heap delta | 27.67 MiB | 27.83 MiB |
| VSIX | 2,633,418 bytes | 2,920,894 bytes |

On a generated folder with 180 Markdown documents per branch, the median first expansion was 3.71 ms in folder mode and 27.09 ms in linked-document mode. Linked mode parses Markdown links and validates targets. The title and accessibility attributes of rendered elements account for the additional HTML. Dastkhat adds 151,544 source bytes (151,594 bytes inside the VSIX) plus its OFL. The VSIX also includes the new localization data and two product screenshots.

Repeat the renderer test with `npm run benchmark -- dist/render.js` after building. Run `node scripts/benchmark-reader.js /path/to/baseline/dist/extension.js` to repeat the cold module and tree probes.

## Visual editing review

Five alternating Chromium runs per build compared the reviewed head `f5d7ad2` with the corrected editor on Windows x64 with an Intel Core i7-1185G7 and 32 GiB RAM. The timings use the same fixture and warm browser in each pair. Activation builds the block list after loading the editor module. Switch time starts after selecting the first paragraph and ends when the last paragraph opens.

| Fixture | UTF-8 bytes | Reviewed activation | Corrected activation | Reviewed switch | Corrected switch |
| --- | ---: | ---: | ---: | ---: | ---: |
| Bilingual preview fixture | 1,244 | 19.3 ms | 19.9 ms | 8.1 ms | 2.7 ms |
| 420 short bilingual paragraphs | 13,860 | 35.7 ms | 36.5 ms | 34.4 ms | 3.0 ms |

The separate webview test measured 2.53 MiB of used JavaScript heap in Reader and 5.00 MiB after activating Visual on the small editing fixture. That run measured 395 ms to first Visual selection and 131 ms from formatting to preview, including the browser harness. The 420-paragraph fixture used 8.41 MiB. A 36,031-byte source-only block remained editable in Source. The 530-block fixture and a 220,011-byte document fell back to Source with their complete text. Reader requested no editing modules. The installed VSIX suite also exercises simultaneous views, hide/reveal and draft recovery. These are local samples. CI checks behavior without absolute timing gates.
