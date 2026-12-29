'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { FileNavigation, canonicalRoot, readLinkSource } = require('../src/file-navigation');
const { markdownLinks } = require('../src/render');

const probe = `
  const { performance } = require('node:perf_hooks');
  const Module = require('node:module');
  const vscode = {
    Uri: { joinPath: () => ({ fsPath: '.' }) },
    window: {
      registerCustomEditorProvider() {},
      tabGroups: { all: [], onDidChangeTabs() {} },
    },
    commands: { registerCommand() {} },
  };
  const load = Module._load;
  Module._load = function (name, ...args) {
    return name === 'vscode' ? vscode : load.call(this, name, ...args);
  };
  global.gc();
  const before = process.memoryUsage();
  const cpu = process.cpuUsage();
  const start = performance.now();
  const extension = require(process.argv[1]);
  const api = extension.activate({ extensionUri: {}, subscriptions: [] });
  const elapsed = performance.now() - start;
  if (api.isRendererLoaded()) throw new Error('Renderer loaded at startup');
  const used = process.cpuUsage(cpu);
  const after = process.memoryUsage();
  console.log(JSON.stringify({
    startupMs: elapsed, cpuMs: (used.user + used.system) / 1000,
    heapDeltaMiB: (after.heapUsed - before.heapUsed) / 2 ** 20,
    rssDeltaMiB: (after.rss - before.rss) / 2 ** 20,
  }));
`;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return Number(sorted[Math.floor(sorted.length / 2)].toFixed(2));
}

function cold(files) {
  const runs = files.map(() => []);
  for (let sample = 0; sample < 9; sample++) {
    files.forEach((file, i) => runs[i].push(JSON.parse(execFileSync(
      process.execPath, ['--expose-gc', '-e', probe, file], { encoding: 'utf8' },
    ))));
  }
  return files.map((file, i) => ({
    file, bytes: fs.statSync(file).size,
    ...Object.fromEntries(Object.keys(runs[i][0]).map((key) => [key, median(runs[i].map((sample) => sample[key]))])),
  }));
}

async function expandTree() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-bench-'));
  try {
    const root = canonicalRoot(temp);
    const folder = path.join(root, '00 docs');
    fs.mkdirSync(folder);
    const file = path.join(root, 'index.md');
    const links = [];
    for (let i = 0; i < 180; i++) {
      const name = `صفحه-${i}.md`;
      fs.writeFileSync(path.join(folder, name), '# نمونه');
      fs.writeFileSync(path.join(root, name), '# نمونه');
      links.push(`[Page ${i}](<00 docs/${name}#نمونه>)`);
    }
    fs.writeFileSync(file, links.join('\n\n'));
    const results = { folder: [], linked: [] };
    for (let sample = 0; sample < 9; sample++) {
      for (const mode of Object.keys(results)) {
        const tree = new FileNavigation(root, readLinkSource, markdownLinks);
        tree.record(file);
        const start = performance.now();
        const snapshot = await tree.list(mode, 'list');
        if (snapshot.root.children.length !== 80 || !snapshot.root.limited) throw new Error('Unexpected tree limit');
        results[mode].push(performance.now() - start);
        tree.dispose();
      }
    }
    return Object.fromEntries(Object.entries(results).map(([mode, values]) => [mode, median(values)]));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

async function main() {
  const files = process.argv.slice(2).map((file) => path.resolve(file));
  files.push(path.resolve(__dirname, '../dist/extension.js'));
  console.log(JSON.stringify({
    node: process.version, platform: process.platform, samples: 9,
    extensionHostProbe: cold(files),
    treeExpansionMs: await expandTree(),
  }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
