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
