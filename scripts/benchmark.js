'use strict';
const { performance } = require('node:perf_hooks');
const path = require('node:path');

const renderer = process.argv[2] ? path.resolve(process.argv[2]) : '../src/render';
const { render } = require(renderer);
const sections = 1100;
const source = Array.from({ length: sections }, (_, n) => [
  '## بخش ' + n + ' · Section ' + n,
  '',
  'این مستند نسخه ۲.۱ است. Use `config.json` for API settings.',
  '',
  '| تنظیم | Value |',
  '| ---: | :--- |',
  '| اندازه | 256 |',
  '',
  'An inline equation $x^2+1$ with a [heading](#section).',
  '',
  ...(n % 3 ? [] : ['```javascript', 'const count = ' + n + ';', '```', '']),
  ...(n % 20 ? [] : ['![نمودار](diagram.png)', '']),
  ...(n % 100 ? [] : ['```mermaid', 'flowchart LR', 'A["آغاز"] --> B["Finish"]', '```', '']),
].join('\n')).join('\n');
const options = { resolveImage: (name) => '/test/' + name };

for (let i = 0; i < 3; i++) render(source, options);
const runs = [];
for (let i = 0; i < 7; i++) {
  global.gc?.();
  const startingHeap = process.memoryUsage().heapUsed;
  const start = performance.now();
  const result = render(source, options);
  runs.push({
    milliseconds: performance.now() - start,
    heapMiB: (process.memoryUsage().heapUsed - startingHeap) / 1024 / 1024,
    htmlBytes: Buffer.byteLength(result.html),
  });
}
function median(key) {
  const values = runs.map((run) => run[key]).sort((a, b) => a - b);
  return Number(values[3].toFixed(2));
}
console.log(JSON.stringify({
  node: process.version, platform: process.platform, sections, lines: source.split('\n').length,
  sourceBytes: Buffer.byteLength(source), runs: runs.length,
  renderMs: median('milliseconds'), heapDeltaMiB: median('heapMiB'), htmlBytes: median('htmlBytes'),
  minMs: Math.min(...runs.map((run) => run.milliseconds)).toFixed(2),
  maxMs: Math.max(...runs.map((run) => run.milliseconds)).toFixed(2),
}, null, 2));
