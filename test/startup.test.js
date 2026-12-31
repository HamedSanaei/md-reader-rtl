'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.join(__dirname, '..');

function runIsolationProbe(targetPath, triggerRender) {
  const probe = `
    'use strict';
    const Module = require('node:module');
    const path = require('node:path');
    const target = process.argv[1];
    const triggerRender = process.argv[2] === '1';
    const loaded = [];
    let provider = null;
    const vscodeMock = {
      Uri: {
        file: (p) => ({ scheme: 'file', fsPath: p, path: p, toString: () => 'file://' + p }),
        joinPath: (base, ...parts) => {
          const fsPath = path.join(base.fsPath, ...parts);
          return { scheme: 'file', fsPath, path: fsPath, toString: () => 'file://' + fsPath };
        },
        parse: (s) => ({ scheme: 'https', fsPath: s, path: s, toString: () => s }),
      },
      window: {
        registerCustomEditorProvider: (_viewType, instance) => {
          provider = instance;
          return { dispose() {} };
        },
        tabGroups: { all: [], activeTabGroup: { activeTab: undefined }, onDidChangeTabs: () => ({ dispose() {} }) },
        showWarningMessage: () => {},
        showInformationMessage: () => {},
        setStatusBarMessage: () => {},
      },
      commands: { registerCommand: () => ({ dispose() {} }), executeCommand: async () => {} },
      workspace: {
        getConfiguration: () => ({ get: (_k, d) => d, inspect: () => ({}) }),
        getWorkspaceFolder: () => undefined,
        onDidChangeTextDocument: () => ({ dispose() {} }),
        onDidChangeConfiguration: () => ({ dispose() {} }),
      },
      TabInputText: class {},
      TabInputCustom: class {},
      ViewColumn: { Beside: -2 },
      ConfigurationTarget: { Global: 1 },
    };
    const origLoad = Module._load;
    Module._load = function (request) {
      loaded.push(request);
      if (request === 'vscode') return vscodeMock;
      return origLoad.apply(this, arguments);
    };
    const ext = require(target);
    const context = {
      extensionUri: vscodeMock.Uri.file(process.cwd()),
      subscriptions: [],
      workspaceState: { get: () => undefined, update: async () => {} },
      globalState: { get: (_k, d) => d, update: async () => {} },
    };
    const api = ext.activate(context);
    const loadedBeforeRender = [...loaded];
    const isLoadedBefore = api.isRendererLoaded();
    let renderResult = null;
    let isLoadedAfter = isLoadedBefore;
    let renderCallsLoaded = [];
    if (triggerRender) {
      const doc = {
        uri: vscodeMock.Uri.file(path.join(process.cwd(), 'sample.md')),
        version: 1,
        getText: () => '# سلام\\n\\n$x^2$ and \`code\`',
      };
      const beforeCount = loaded.length;
      renderResult = provider.renderDocument(doc, 'auto', () => null, (u) => u.toString());
      const second = provider.renderDocument(doc, 'auto', () => null, (u) => u.toString());
      isLoadedAfter = api.isRendererLoaded();
      renderCallsLoaded = loaded.slice(beforeCount);
      if (second.html !== renderResult.html) throw new Error('Memoized renderer produced inconsistent output');
    }
    console.log(JSON.stringify({
      isLoadedBefore,
      isLoadedAfter,
      loadedBeforeRender,
      renderCallsLoaded,
      hasHtml: Boolean(renderResult && renderResult.html.includes('dir="rtl"') && renderResult.html.includes('katex')),
    }));
  `;
  const output = execFileSync(process.execPath, ['-e', probe, targetPath, triggerRender ? '1' : '0'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, MD_READER_DISABLE_UPDATE_CHECK: '1' },
  });
  return JSON.parse(output.trim());
}

test('source extension activation defers renderer and heavy dependencies until first render', () => {
  const sourceEntry = path.join(root, 'src', 'extension.js');
  const startupOnly = runIsolationProbe(sourceEntry, false);
  assert.equal(startupOnly.isLoadedBefore, false);
  for (const mod of startupOnly.loadedBeforeRender) {
    assert.doesNotMatch(mod, /(?:^|\/)(?:render|math|extended-markdown|direction|file-navigation)$|markdown-it|katex|highlight\.js/,
      `Unexpected heavy module loaded at startup: ${mod}`);
  }

  const withRender = runIsolationProbe(sourceEntry, true);
  assert.equal(withRender.isLoadedBefore, false);
  assert.equal(withRender.isLoadedAfter, true);
  assert.equal(withRender.hasHtml, true);
  assert.ok(withRender.renderCallsLoaded.includes('./render'));
});

test('packaged dist/extension.js keeps renderer in a separate lazy-loaded bundle', () => {
  const distExtension = path.join(root, 'dist', 'extension.js');
  const distRender = path.join(root, 'dist', 'render.js');
  if (!fs.existsSync(distExtension) || !fs.existsSync(distRender)) {
    if (process.env.MD_READER_REQUIRE_PACKAGED === '1') {
      assert.fail('Expected built dist/extension.js and dist/render.js bundles when MD_READER_REQUIRE_PACKAGED=1');
    }
    return;
  }

  assert.ok(fs.statSync(distExtension).size < 64 * 1024, 'dist/extension.js should stay lightweight');
  const startupOnly = runIsolationProbe(distExtension, false);
  assert.equal(startupOnly.isLoadedBefore, false);
  assert.ok(!startupOnly.loadedBeforeRender.includes('./render'), 'dist/render.js must not load during startup');

  const withRender = runIsolationProbe(distExtension, true);
  assert.equal(withRender.isLoadedBefore, false);
  assert.equal(withRender.isLoadedAfter, true);
  assert.equal(withRender.hasHtml, true);
  assert.ok(withRender.renderCallsLoaded.includes('./render'), 'first render must load ./render lazily');
});
