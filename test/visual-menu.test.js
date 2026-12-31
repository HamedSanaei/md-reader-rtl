'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const path = require('node:path');
const { test } = require('node:test');
const manifest = require('../package.json');
const { validMessage } = require('../src/policy');

const ROOT = path.resolve(__dirname, '..');

test('VS Code manifest contributes Visual Undo/Redo commands and supported custom-editor menus', () => {
  const commands = new Map(manifest.contributes.commands.map((entry) => [entry.command, entry]));
  const undo = commands.get('mdReaderRtl.visualUndo');
  const redo = commands.get('mdReaderRtl.visualRedo');
  assert.ok(undo, 'mdReaderRtl.visualUndo command must be declared');
  assert.ok(redo, 'mdReaderRtl.visualRedo command must be declared');
  assert.equal(undo.title, '%commandVisualUndo%');
  assert.equal(redo.title, '%commandVisualRedo%');
  assert.equal(
    undo.enablement,
    'activeCustomEditorId == mdReaderRtl.viewer && mdReaderRtl.visualEditorActive && mdReaderRtl.visualCanUndo'
  );
  assert.equal(
    redo.enablement,
    'activeCustomEditorId == mdReaderRtl.viewer && mdReaderRtl.visualEditorActive && mdReaderRtl.visualCanRedo'
  );

  // VS Code does not support extensions injecting into top-level native menubar/edit/menu.
  assert.equal(manifest.contributes.menus['menubar/edit/menu'], undefined);

  const visualOnly = 'activeCustomEditorId == mdReaderRtl.viewer && mdReaderRtl.visualEditorActive';
  for (const surface of ['editor/title', 'webview/context', 'commandPalette']) {
    const items = manifest.contributes.menus[surface];
    const expectedWhen = surface === 'webview/context' ? `webviewId == 'mdReaderRtl.viewer' && ${visualOnly}` : visualOnly;
    assert.ok(Array.isArray(items), `menu surface ${surface} must be defined`);
    for (const command of ['mdReaderRtl.visualUndo', 'mdReaderRtl.visualRedo']) {
      const conditions = items.filter((item) => item.command === command).map((item) => item.when);
      assert.deepEqual(conditions, [expectedWhen], `${command} must appear only in the reader's Visual mode on ${surface}`);
    }
  }
});

test('editorHistoryState message policy validates strictly', () => {
  assert.equal(validMessage({ type: 'editorHistoryState', active: true, canUndo: true, canRedo: false }), true);
  assert.equal(validMessage({ type: 'editorHistoryState', active: false, canUndo: false, canRedo: false }), true);
  assert.equal(validMessage({ type: 'editorHistoryState', active: 'yes', canUndo: false, canRedo: false }), false);
  assert.equal(validMessage({ type: 'editorHistoryState', active: true, canUndo: 1, canRedo: false }), false);
  assert.equal(validMessage({ type: 'editorHistoryState', active: true, canUndo: false }), false);
});

test('extension host tracks per-tab Visual history context keys and routes commands only to the active Visual tab', async (t) => {
  const originalLoad = Module._load;
  const commands = new Map();
  const contextValues = new Map();
  const tabListeners = [];
  const groupListeners = [];
  let customProvider = null;
  let applyEditCalls = 0;

  class TabInputCustom {
    constructor(uri, viewType) {
      this.uri = uri;
      this.viewType = viewType;
    }
  }
  class TabInputText {
    constructor(uri) {
      this.uri = uri;
    }
  }
  class Uri {
    constructor(fsPath) {
      this.scheme = 'file';
      this.fsPath = fsPath;
      this.path = fsPath.replace(/\\/g, '/');
    }
    toString() {
      return 'file://' + this.path;
    }
    static file(fsPath) {
      return new Uri(fsPath);
    }
    static joinPath(base, ...parts) {
      return new Uri(path.join(base.fsPath, ...parts));
    }
  }

  const activeGroup = { viewColumn: 1, isActive: true, tabs: [], activeTab: undefined };
  const vscodeMock = {
    Uri,
    TabInputCustom,
    TabInputText,
    ViewColumn: { Beside: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    env: { language: 'en', clipboard: { writeText: async () => {} }, openExternal: async () => true },
    commands: {
      registerCommand(id, handler) {
        commands.set(id, handler);
        return { dispose: () => commands.delete(id) };
      },
      async executeCommand(id, ...args) {
        if (id === 'setContext') contextValues.set(args[0], args[1]);
        return true;
      },
    },
    window: {
      tabGroups: {
        all: [activeGroup],
        get activeTabGroup() { return activeGroup; },
        onDidChangeTabs(listener) {
          tabListeners.push(listener);
          return { dispose: () => {} };
        },
        onDidChangeTabGroups(listener) {
          groupListeners.push(listener);
          return { dispose: () => {} };
        },
      },
      registerCustomEditorProvider(_viewType, provider) {
        customProvider = provider;
        return { dispose: () => {} };
      },
      showInformationMessage: async () => {},
      showWarningMessage: async () => {},
      setStatusBarMessage: () => {},
    },
    workspace: {
      textDocuments: [],
      getWorkspaceFolder: () => null,
      getConfiguration: () => ({
        get: (_k, fallback) => fallback,
        inspect: () => undefined,
        update: async () => {},
      }),
      onDidChangeTextDocument: () => ({ dispose: () => {} }),
      onDidChangeConfiguration: () => ({ dispose: () => {} }),
      applyEdit: async () => {
        applyEditCalls++;
        return true;
      },
    },
  };

  const extensionPath = require.resolve('../src/extension');
  delete require.cache[extensionPath];
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return vscodeMock;
    return originalLoad.apply(this, arguments);
  };
  t.after(() => {
    Module._load = originalLoad;
    delete require.cache[extensionPath];
  });

  const extension = require('../src/extension');
  const subscriptions = [];
  const context = {
    extensionUri: Uri.file(ROOT),
    subscriptions,
    globalState: { get: (_k, d) => d, update: async () => {} },
    workspaceState: { get: (_k, d) => d, update: async () => {} },
  };
  const api = extension.activate(context);
  t.after(() => {
    for (const sub of subscriptions) sub?.dispose?.();
  });

  assert.ok(commands.has('mdReaderRtl.visualUndo'));
  assert.ok(commands.has('mdReaderRtl.visualRedo'));
  assert.equal(contextValues.get('mdReaderRtl.visualEditorActive'), false);
  assert.equal(contextValues.get('mdReaderRtl.visualCanUndo'), false);
  assert.equal(contextValues.get('mdReaderRtl.visualCanRedo'), false);

  function createFakePanel(filePath, viewColumn = 1) {
    const uri = Uri.file(filePath);
    const document = {
      uri,
      version: 1,
      isDirty: false,
      getText: () => '# Sample\n\nParagraph\n',
      save: async () => true,
    };
    const posted = [];
    let onMessage;
    let onViewState;
    let onDispose;
    const panel = {
      active: false,
      visible: false,
      viewColumn,
      webview: {
        options: {},
        html: '',
        cspSource: 'vscode-webview:',
        asWebviewUri: (u) => u,
        postMessage(msg) {
          posted.push(msg);
          return Promise.resolve(true);
        },
        onDidReceiveMessage(fn) {
          onMessage = fn;
          return { dispose: () => {} };
        },
      },
      onDidChangeViewState(fn) {
        onViewState = fn;
        return { dispose: () => {} };
      },
      onDidDispose(fn) {
        onDispose = fn;
        return { dispose: () => {} };
      },
    };
    customProvider.resolveCustomTextEditor(document, panel);
    return {
      uri,
      panel,
      posted,
      receive: (msg) => onMessage(msg),
      setActive(active) {
        panel.active = active;
        panel.visible = active;
        onViewState?.();
      },
      dispose() {
        panel.active = false;
        onDispose?.();
      },
    };
  }

  const fileA = path.join(ROOT, 'test', 'fixtures', 'preview.md');
  const fileB = path.join(ROOT, 'README.md');
  const tabA = createFakePanel(fileA, 1);
  const tabB = createFakePanel(fileB, 1);

  const activateCustomTab = (target) => {
    tabA.setActive(target === tabA);
    tabB.setActive(target === tabB);
    activeGroup.activeTab = target
      ? { input: new TabInputCustom(target.uri, 'mdReaderRtl.viewer'), group: activeGroup, isActive: true }
      : undefined;
    for (const fn of tabListeners) fn({ opened: [], closed: [], changed: [] });
  };

  // Tab A becomes active and enters Visual mode with canUndo=true, canRedo=false.
  activateCustomTab(tabA);
  await tabA.receive({ type: 'ready' });
  await tabA.receive({ type: 'editorMode', value: 'visual' });
  await tabA.receive({ type: 'editorHistoryState', active: true, canUndo: true, canRedo: false });
  assert.deepEqual(api.getVisualContext(), { active: true, canUndo: true, canRedo: false });
  assert.equal(contextValues.get('mdReaderRtl.visualEditorActive'), true);
  assert.equal(contextValues.get('mdReaderRtl.visualCanUndo'), true);
  assert.equal(contextValues.get('mdReaderRtl.visualCanRedo'), false);

  // Executing Visual Undo forwards editorIntent ONLY to Tab A and never edits TextDocument directly.
  const undoSent = commands.get('mdReaderRtl.visualUndo')();
  assert.equal(undoSent, true);
  assert.deepEqual(tabA.posted.filter((m) => m.type === 'editorIntent'), [{ type: 'editorIntent', action: 'editorUndo' }]);
  assert.deepEqual(tabB.posted.filter((m) => m.type === 'editorIntent'), []);
  assert.equal(applyEditCalls, 0);

  // Executing Visual Redo while unavailable does nothing.
  assert.equal(commands.get('mdReaderRtl.visualRedo')(), false);
  assert.equal(tabA.posted.filter((m) => m.type === 'editorIntent').length, 1);

  // Switch to Tab B (Reader mode) -> context keys immediately clear and Tab A cannot receive commands.
  activateCustomTab(tabB);
  await tabB.receive({ type: 'ready' });
  assert.deepEqual(api.getVisualContext(), { active: false, canUndo: false, canRedo: false });
  assert.equal(contextValues.get('mdReaderRtl.visualEditorActive'), false);
  assert.equal(commands.get('mdReaderRtl.visualUndo')(), false);
  assert.equal(commands.get('mdReaderRtl.visualRedo')(), false);
  assert.equal(tabA.posted.filter((m) => m.type === 'editorIntent').length, 1);

  // Tab B enters Visual mode with independent history state (canUndo=false, canRedo=true).
  await tabB.receive({ type: 'editorMode', value: 'visual' });
  await tabB.receive({ type: 'editorHistoryState', active: true, canUndo: false, canRedo: true });
  assert.deepEqual(api.getVisualContext(), { active: true, canUndo: false, canRedo: true });
  assert.equal(commands.get('mdReaderRtl.visualUndo')(), false);
  assert.equal(commands.get('mdReaderRtl.visualRedo')(), true);
  assert.deepEqual(tabB.posted.filter((m) => m.type === 'editorIntent'), [{ type: 'editorIntent', action: 'editorRedo' }]);
  assert.equal(tabA.posted.filter((m) => m.type === 'editorIntent').length, 1);

  // Switch to a plain Source text tab -> Visual context keys immediately clear.
  tabA.setActive(false);
  tabB.setActive(false);
  activeGroup.activeTab = { input: new TabInputText(tabA.uri), group: activeGroup, isActive: true };
  for (const fn of tabListeners) fn({ opened: [], closed: [], changed: [] });
  assert.deepEqual(api.getVisualContext(), { active: false, canUndo: false, canRedo: false });
  assert.equal(contextValues.get('mdReaderRtl.visualEditorActive'), false);
  assert.equal(commands.get('mdReaderRtl.visualUndo')(), false);
  assert.equal(commands.get('mdReaderRtl.visualRedo')(), false);

  // Switch back to Tab A -> restores Tab A's own history state.
  activateCustomTab(tabA);
  assert.deepEqual(api.getVisualContext(), { active: true, canUndo: true, canRedo: false });

  // Switch Tab A from Visual to Reader -> clears context keys.
  await tabA.receive({ type: 'editorMode', value: 'reader' });
  assert.deepEqual(api.getVisualContext(), { active: false, canUndo: false, canRedo: false });

  // Re-enter Visual on Tab B and dispose -> clears context keys.
  activateCustomTab(tabB);
  assert.deepEqual(api.getVisualContext(), { active: true, canUndo: false, canRedo: true });
  tabB.dispose();
  assert.deepEqual(api.getVisualContext(), { active: false, canUndo: false, canRedo: false });
});

test('Electron native Edit menu preserves single Undo/Redo entries and platform Redo shortcuts', () => {
  const source = fs.readFileSync(path.join(ROOT, 'desktop', 'main.js'), 'utf8');
  assert.equal((source.match(/label:\s*t\('editorUndo'\)/g) || []).length, 1, 'must have exactly one Edit Undo menu item');
  assert.equal((source.match(/label:\s*t\('editorRedo'\)/g) || []).length, 1, 'must have exactly one Edit Redo menu item');
  assert.match(source, /platform === 'darwin' \? 'Cmd\+Shift\+Z' : 'Ctrl\+Y'/);
  assert.match(source, /st\?\.editSession && st\.editMode === 'visual'\) send\(st, \{ type: 'editorIntent', action: 'editorUndo' \}\)/);
  assert.match(source, /st\?\.editSession && st\.editMode === 'visual'\) send\(st, \{ type: 'editorIntent', action: 'editorRedo' \}\)/);
});
