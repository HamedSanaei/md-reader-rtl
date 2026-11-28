# Performance

On Windows x64 with an Intel Core i7-1185G7 and Node 26.3.0, the generated fixture contains 1,100 headings, 12,633 lines, 1,100 tables, 367 code blocks, 55 image references, 11 Mermaid fences, and 1,100 inline equations. The command warmed each renderer three times, then took seven measurements with an explicit garbage collection before each.

| Renderer | Median render | Median heap increase during render | Output HTML |
| --- | ---: | ---: | ---: |
| Foundation `43f06b2` with its locked dependencies | 104.47 ms | 34.02 MiB | 593,935 bytes |
| Feature renderer with per-document KaTeX cache | 157.97 ms | 29.15 MiB | 2,036,723 bytes |

The output grew because math includes accessible MathML and styled HTML, and code and outline features add structure. The heap delta is allocation on return, measured before a follow-up collection. Timings cover extension-host Markdown rendering with an injected image resolver. They exclude DOM insertion, file reads, and browser diagram layout.

Run `node --expose-gc scripts/benchmark.js`. To compare against another checkout, install that checkout's locked dependencies, then pass its absolute `src/render.js` path as the first argument. Live typing is debounced, theme and typography changes reuse rendered HTML, search indexing is deferred until Find is used, and Mermaid loads when a diagram nears the viewport.
