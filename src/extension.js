'use strict';
const vscode = require('vscode');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { shell } = require('./shell');
const { classifyLink, splitLink, validMessage } = require('./policy');
const { localPaths } = require('./resources');
const { defaults, validPreference, readerSettings, FONT_SIZE, MIN_FONT, MAX_FONT } = require('./settings');
const { languagePayload, localization } = require('./i18n');
const { PrintFiles } = require('./print');

const VIEW_TYPE = 'mdReaderRtl.viewer';
const RENDER_DELAY_MS = 150;
const MARKDOWN_FILE = /\.(md|markdown)$/i;
const sourceUris = new Set(); // Selected text tabs stay text until that tab closes.
let renderer;

function loadRenderer() {
  renderer ??= require('./render');
  return renderer;
}

function resources(document) {
  if (document.uri.scheme !== 'file') return { resolve: () => null };
  const directory = path.dirname(document.uri.fsPath);
  const workspace = vscode.workspace.getWorkspaceFolder(document.uri)?.uri;
  const workspacePath = workspace?.scheme === 'file' ? workspace.fsPath : undefined;
  try {
    return {
      resolve: localPaths(directory, workspacePath),
      root: vscode.Uri.file(fs.realpathSync(workspacePath || directory)),
    };
  } catch {
    return { resolve: () => null };
  }
}

class Provider {
  constructor(context) {
    this.context = context;
    this.mediaUri = vscode.Uri.joinPath(context.extensionUri, 'media');
    this.runtimeUri = vscode.Uri.joinPath(context.extensionUri, 'dist');
    this.printFiles = new PrintFiles(this.mediaUri.fsPath, vscode.Uri.joinPath(this.runtimeUri, 'katex', 'katex.min.css').fsPath);
    this.panels = new Set();
    this.pendingAnchors = new Map();
    this.lastRender = null;
    this.fileSessions = new Map();
    this.editingDocuments = new Set();
    context.subscriptions.push(this.printFiles);
    const groupsChanged = vscode.window.tabGroups.onDidChangeTabGroups?.(() => this.pruneFileSessions());
    if (groupsChanged) context.subscriptions.push(groupsChanged);
    context.subscriptions.push({ dispose: () => {
      for (const session of this.fileSessions.values()) session.dispose();
      this.fileSessions.clear();
    } });
  }

  settings(document) {
    const config = vscode.workspace.getConfiguration('mdReaderRtl', document.uri);
    const explicit = config.inspect('fontSize');
    const configured = ['globalValue', 'workspaceValue', 'workspaceFolderValue', 'globalLanguageValue', 'workspaceLanguageValue', 'workspaceFolderLanguageValue']
      .some((key) => explicit?.[key] !== undefined);
    const values = Object.fromEntries(Object.keys(defaults).map((key) => [key, config.get(key)]));
    if (!configured) delete values.fontSize;
    const settings = readerSettings(values, this.context.workspaceState.get(`mode:${document.uri}`),
      this.context.globalState.get('fontSize', FONT_SIZE));
    return { ...settings, ui: languagePayload(settings.language, vscode.env?.language) };
  }

  hostMessage(settings, key) {
    const fallback = settings.ui.messages[key];
    if (settings.language !== 'auto' || !vscode.l10n) return fallback;
    const english = localization('en').messages[key];
    const translated = vscode.l10n.t(english);
    return translated === english ? fallback : translated;
  }

  async setPreferences(config, values) {
    for (const [key, value] of Object.entries(values)) {
      if (!validPreference(key, value)) continue;
      const scope = config.inspect(key);
      const target = scope?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder :
        scope?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
      await config.update(key, value, target);
    }
  }

  groupFor(panel) {
    return vscode.window.tabGroups.all.find((group) => group.viewColumn === panel.viewColumn);
  }

  pruneFileSessions() {
    for (const [group, session] of this.fileSessions) {
      const hasReader = group.tabs?.some((tab) =>
        tab.input instanceof vscode.TabInputCustom && tab.input.viewType === VIEW_TYPE);
      if (vscode.window.tabGroups.all.includes(group) && (hasReader ||
          [...this.panels].some((item) => this.groupFor(item.panel) === group))) continue;
      session.dispose();
      this.fileSessions.delete(group);
    }
  }

  fileNavigation(document, panel, root, create = false) {
    const group = this.groupFor(panel);
    if (!group || !root || document.uri.scheme !== 'file') return null;
    let session = this.fileSessions.get(group);
    if (!create && !session) return null;
    const { FileNavigation, canonicalRoot, readLinkSource, MAX_LINK_SOURCE } = require('./file-navigation');
    const folder = canonicalRoot(root.fsPath);
    if (!folder) return null;
    let file;
    try {
      file = fs.realpathSync(document.uri.fsPath);
    } catch {
      return null; // A retained buffer may outlive its on-disk file.
    }
    if (session?.pending && session.pending !== file) return null;
    if (!session || (session.root !== folder && !session.target({ file }))) {
      session?.dispose();
      const openDocument = (target) => vscode.workspace.textDocuments.find((entry) =>
        entry.uri.scheme === 'file' && path.relative(entry.uri.fsPath, target) === '');
      const bufferIds = new WeakMap();
      let sequence = 0;
      session = new FileNavigation(folder, (target) => {
        const open = openDocument(target);
        if (!open) return readLinkSource(target);
        const text = open.getText();
        const bytes = Buffer.from(text.slice(0, MAX_LINK_SOURCE), 'utf8');
        return {
          text: bytes.subarray(0, MAX_LINK_SOURCE).toString('utf8'),
          truncated: text.length > MAX_LINK_SOURCE || bytes.length > MAX_LINK_SOURCE,
        };
      }, (text) => loadRenderer().markdownLinks(text),
      vscode.workspace.getWorkspaceFolder(document.uri) ? () => folder : path.dirname,
      (target) => {
        const open = openDocument(target);
        if (!open) return undefined;
        if (!bufferIds.has(open)) bufferIds.set(open, ++sequence);
        return 'buffer:' + bufferIds.get(open) + ':' + open.version;
      });
      this.fileSessions.set(group, session);
    }
    if (!session.target({ file })) return null;
    session.activate(file);
    return session;
  }

  async navigateReader(session, target, fragment, column, entry) {
    if (!session) return this.openReader(target, fragment, column);
    if (session.pending) return;
    const { index, history } = session;
    const file = entry?.file || fs.realpathSync(target.fsPath);
    if (!session.target({ file })) return this.openReader(target, fragment, column);
    session.pending = file;
    session.history = history.slice();
    if (entry?.index !== undefined) session.position(entry.index);
    else session.record(file, fragment);
    try {
      await this.openReader(target, fragment, column);
    } catch (error) {
      session.history = history;
      session.index = index;
      session.generation++;
      throw error;
    } finally {
      session.pending = undefined;
      for (const item of this.panels) {
        if (item.panel.active && item.panel.viewColumn === column) item.update();
      }
    }
  }

  async handleFileTree(item, message) {
    if (item.disposed || !item.ready || !item.panel.active) return;
    const { action, mode, id, request } = message;
    const bootstrap = action === 'list' && message.sessionId === undefined;
    if (bootstrap) {
      const session = item.reconcile(true);
      if (session) {
        session.visible = true;
        item.publishFiles();
      } else {
        item.panel.webview.postMessage({ type: 'fileTree', request, sessionId: null, generation: 0 });
      }
      return;
    }
    const session = item.files;
    if (!session?.matches(message) || this.fileSessions.get(this.groupFor(item.panel)) !== session) {
      item.reconcile();
      item.publishFiles(true);
      return;
    }
    if (session.pending) return;
    if (action === 'hide') { session.visible = false; return; }
    session.visible = true;
    const entry = action === 'open' ? session.open(mode, id) :
      action === 'back' || action === 'forward' ? session.step(action === 'back' ? -1 : 1) : undefined;
    if (entry) {
      await this.navigateReader(session, vscode.Uri.file(entry.file), entry.fragment, item.panel.viewColumn, entry);
      if (item.disposed || !item.panel.active || item.files !== session || !session.matches(message)) return;
    }
    const tree = await session.list(mode, action, id);
    if (!item.disposed && item.panel.active && item.files === session && session.matches(message) && !session.pending &&
        this.fileSessions.get(this.groupFor(item.panel)) === session) {
      item.panel.webview.postMessage({ type: 'fileTree', request, ...tree });
    }
  }

  renderDocument(document, mode, resolve, toUrl, messages) {
    const images = new Map();
    const { render } = loadRenderer();
    return render(document.getText(), {
      mode,
      messages,
      resolveImage: (source) => {
        if (!images.has(source)) {
          const file = resolve(source, true);
          images.set(source, file ? toUrl(vscode.Uri.file(file)) : null);
        }
        return images.get(source);
      },
    });
  }

  resolveCustomTextEditor(document, panel) {
    const key = document.uri.toString();
    const webview = panel.webview;
    const { resolve, root } = resources(document);
    webview.options = {
      enableScripts: true,
      enableCommandUris: false,
      localResourceRoots: [this.mediaUri, this.runtimeUri, ...(root ? [root] : [])],
    };
    webview.html = this.shell(webview, this.settings(document));

    let ready = false;
    let timer;
    let cache;
    let lastSettings;
    let editorSession;
    const editorAvailable = document.uri.scheme === 'file' && MARKDOWN_FILE.test(document.uri.fsPath);
    const editorState = (extra = {}) => {
      if (!editorSession || item.disposed) return;
      const { normalizeSource } = require('./editing');
      webview.postMessage({
        type: 'editorState', session: editorSession, revision: document.version,
        source: normalizeSource(document.getText()), dirty: document.isDirty, ...extra,
      });
    };
    const applyEditorChange = async (message) => {
      if (!editorSession || message.session !== editorSession) return;
      const { applicableChange, applyChange, normalizeSource, physicalOffset } = require('./editing');
      const raw = document.getText();
      const source = normalizeSource(raw);
      if (message.revision !== document.version || !applicableChange(source, message.change) ||
          this.editingDocuments.has(key)) {
        editorState({ request: message.request, accepted: false });
        return;
      }
      const change = message.change;
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(
        document.positionAt(physicalOffset(raw, change.start)),
        document.positionAt(physicalOffset(raw, change.end)),
      ), change.text);
      let accepted = false;
      this.editingDocuments.add(key);
      try {
        accepted = await vscode.workspace.applyEdit(edit) &&
          normalizeSource(document.getText()) === applyChange(source, change);
      } finally {
        this.editingDocuments.delete(key);
        editorState({ request: message.request, accepted });
        for (const view of this.panels) if (view !== item && view.key === key) view.editorState();
      }
    };
    let allowedLinks = new Set();
    const update = (refresh = false) => {
      if (!ready || item.disposed) return;
      if (panel.active) item.reconcile();
      const settings = this.settings(document);
      const fileContext = panel.active ? item.fileContext() : undefined;
      const refreshFiles = panel.active && panel.visible && (refresh === true || refresh === settings.fileNavigation);
      if (cache?.version === document.version && cache.mode === settings.mode) {
        webview.postMessage({ type: 'settings', fileContext, refreshFiles, ...settings });
      } else {
        const rendered = this.renderDocument(document, settings.mode, resolve, (uri) => webview.asWebviewUri(uri).toString(), settings.ui.messages);
        cache = { version: document.version, mode: settings.mode, ...rendered };
        allowedLinks = new Set(rendered.links || []);
        this.lastRender = { uri: key, ...rendered, settings };
        webview.postMessage({
          type: 'render', html: rendered.html, dir: rendered.dir, headings: rendered.headings,
          revision: document.version, editorAvailable, fileContext, refreshFiles, ...settings,
        });
      }
      lastSettings = settings;
      this.showPendingAnchor(key, panel.viewColumn, webview);
    };

    const item = {
      key, panel, get ready() { return ready; }, update, editorState,
      files: null,
      reconcile: (create = false) => {
        item.files = this.fileNavigation(document, panel, root, create);
        return item.files;
      },
      fileContext: () => item.files?.context() ?? { sessionId: null, generation: 0, fileNavigationOpen: false },
      publishFiles: (refresh = false) => {
        if (ready && !item.disposed && panel.active) {
          webview.postMessage({ type: 'filesContext', fileContext: item.fileContext(), refresh });
        }
      },
    };
    this.panels.add(item);
    const changes = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() !== key) return;
      if (!this.editingDocuments.has(key)) editorState();
      if (!event.contentChanges.length) return;
      clearTimeout(timer);
      timer = setTimeout(() => update('linked'), RENDER_DELAY_MS);
    });
    const settingsChanges = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('mdReaderRtl', document.uri)) update();
    });
    const viewChanges = panel.onDidChangeViewState(() => {
      this.pruneFileSessions();
      if (panel.active) update(true);
      else item.files = null;
    });
    panel.onDidDispose(() => {
      item.disposed = true;
      clearTimeout(timer);
      viewChanges.dispose();
      changes.dispose();
      settingsChanges.dispose();
      this.panels.delete(item);
      this.pruneFileSessions();
    });

    webview.onDidReceiveMessage(async (message) => {
      if (item.disposed || !validMessage(message)) return;
      const config = vscode.workspace.getConfiguration('mdReaderRtl', document.uri);
      try {
        switch (message.type) {
          case 'ready':
            ready = true;
            cache = undefined;
            update();
            break;
          case 'setPreferences':
            await this.setPreferences(config, message.value);
            update();
            break;
          case 'fileTree':
            await this.handleFileTree(item, message);
            break;
          case 'setMode':
            await this.context.workspaceState.update(`mode:${key}`, message.value);
            for (const view of this.panels) if (view.key === key) view.update();
            break;
          case 'setFontSize':
            await config.update('fontSize', Math.min(MAX_FONT, Math.max(MIN_FONT, message.value)), vscode.ConfigurationTarget.Global);
            update();
            break;
          case 'setAppearance':
            await config.update('appearance', message.value, vscode.ConfigurationTarget.Global);
            update();
            break;
          case 'link':
            if (allowedLinks.has(message.href)) await this.openLink(resolve, message.href, panel, document, root);
            break;
          case 'editSource':
            await editSource(document.uri);
            break;
          case 'editorMode':
            if (editorAvailable && message.value === 'visual') {
              const { MAX_EDIT_LENGTH } = require('./editing');
              if (document.getText().length > MAX_EDIT_LENGTH || document.getText().includes('\0')) {
                webview.postMessage({ type: 'status', value: this.hostMessage(this.settings(document), 'editorUnavailable') });
                break;
              }
              editorSession ??= crypto.randomUUID();
              editorState({ mode: 'visual' });
            } else if (editorSession && message.value === 'reader') {
              editorState({ mode: 'reader' });
            }
            break;
          case 'editorEdit':
            await applyEditorChange(message);
            break;
          case 'editorSave':
            if (editorSession && editorSession === message.session) {
              if (document.version === message.revision && !this.editingDocuments.has(key)) {
                const saved = await document.save();
                webview.postMessage({ type: 'status', value: this.hostMessage(this.settings(document),
                  saved ? 'editorSaved' : 'editorSaveFailed') });
              }
              editorState();
            }
            break;
          case 'editorCopyDraft':
            if (editorSession && editorSession === message.session) await vscode.env.clipboard.writeText(message.value);
            break;
          case 'print':
            if (cache && message.revision === cache.version && cache.version === document.version && lastSettings) {
              await this.print(document, resolve, message.diagrams, lastSettings);
            } else {
              vscode.window.showInformationMessage(this.hostMessage(this.settings(document), 'changed'));
            }
            break;
          case 'copyCode':
            await vscode.env.clipboard.writeText(message.value);
            break;
          case 'copied':
            vscode.window.setStatusBarMessage('Md Reader RTL: ' + this.hostMessage(this.settings(document), 'copied'), 3000);
            break;
        }
      } catch (error) {
        if (item.disposed) return;
        if (message.type === 'fileTree') item.publishFiles(true);
        vscode.window.showWarningMessage(this.hostMessage(this.settings(document), 'actionFailed'));
      }
    });
  }

  showPendingAnchor(key, column, webview) {
    const id = JSON.stringify([key, column]);
    const pending = this.pendingAnchors.get(id);
    if (!pending) return;
    this.pendingAnchors.delete(id);
    clearTimeout(pending.timeout);
    webview.postMessage({ type: 'anchor', anchor: pending.anchor });
  }

  async openLink(resolve, href, panel, document, root) {
    const column = panel.viewColumn;
    const type = classifyLink(href);
    if (type === 'external') {
      await vscode.env.openExternal(vscode.Uri.parse(href));
      return;
    }
    if (type !== 'relative') return;
    const file = resolve(href);
    if (!file) {
      vscode.window.showWarningMessage(this.hostMessage(this.settings(document), 'linkedMissing'));
      return;
    }
    const { fragment } = splitLink(href);
    const target = vscode.Uri.file(file);
    const key = target.toString();
    const line = /^L([1-9]\d{0,8})$/.exec(fragment);
    if (!line && MARKDOWN_FILE.test(file)) {
      const session = panel.active ? this.fileNavigation(document, panel, root, true) : null;
      await this.navigateReader(session, target, fragment || undefined, column);
    } else {
      const text = await vscode.workspace.openTextDocument(target);
      sourceUris.add(key);
      const position = new vscode.Position(line ? Math.min(Number(line[1]), text.lineCount) - 1 : 0, 0);
      await vscode.window.showTextDocument(text, { viewColumn: column, selection: new vscode.Range(position, position) });
    }
  }

  async openReader(target, fragment, column) {
    const key = target.toString();
    const id = JSON.stringify([key, column]);
    if (fragment !== undefined) {
      clearTimeout(this.pendingAnchors.get(id)?.timeout);
      const timeout = setTimeout(() => this.pendingAnchors.delete(id), 15_000);
      this.pendingAnchors.set(id, { anchor: fragment, timeout });
    }
    try {
      await vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE, { viewColumn: column });
    } catch (error) {
      clearTimeout(this.pendingAnchors.get(id)?.timeout);
      this.pendingAnchors.delete(id);
      throw error;
    }
    const opened = [...this.panels].find((view) => view.key === key && view.ready && view.panel.viewColumn === column);
    if (opened) {
      opened.update();
    }
  }

  async print(document, resolve, diagrams, settings) {
    const { html, dir } = this.renderDocument(document, settings.mode, resolve, (uri) => uri.toString(), settings.ui.messages);
    const file = await this.printFiles.create({ html, dir, settings, title: path.basename(document.uri.path), diagrams });
    const opened = await vscode.env.openExternal(vscode.Uri.file(file));
    if (!opened) vscode.window.showWarningMessage(this.hostMessage(settings, 'printBrowser') + ' ' + file);
  }

  shell(webview, settings) {
    const asset = (name) => webview.asWebviewUri(vscode.Uri.joinPath(this.mediaUri, name)).toString();
    const runtime = (name) => webview.asWebviewUri(vscode.Uri.joinPath(this.runtimeUri, name)).toString();
    const nonce = crypto.randomBytes(16).toString('base64url');
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource} data:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src 'nonce-${nonce}' 'strict-dynamic'`,
      "base-uri 'none'",
      "form-action 'none'",
      "object-src 'none'",
    ].join('; ');
    return shell({
      css: asset('viewer.css'),
      katexCss: runtime('katex/katex.min.css'),
      js: asset('viewer.js'),
      navigation: asset('navigation.js'),
      diagrams: runtime('diagrams.js'),
      editor: runtime('editor.js'),
      nonce,
      csp,
      ui: localization(settings.language, vscode.env?.language),
    });
  }
}

async function editSource(uri) {
  sourceUris.add(uri.toString());
  const document = await vscode.workspace.openTextDocument(uri);
  return vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: false });
}

// ── Open Markdown in the viewer ───────────────────────────────────────────────
// The custom editor stays at priority "option" and plain text tabs are switched here, because a
// "default" custom editor also takes over diff views: git diffs and agent edit approvals would break.
// Diff tabs have a different input type, so this code never sees them.

const SWITCH_DELAY_MS = 60;
const REOPEN_WINDOW_MS = 250;
const switching = new Set();
const viewerClosedAt = new Map();

function isMarkdownTextTab(tab) {
  const input = tab.input;
  return (
    input instanceof vscode.TabInputText &&
    (input.uri.scheme === 'file' || input.uri.scheme === 'vscode-remote') &&
    MARKDOWN_FILE.test(input.uri.path)
  );
}

function findTextTab(group, uri) {
  return group.tabs.find((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri);
}

async function switchToViewer(uri, viewColumn) {
  const key = uri.toString();
  const group = vscode.window.tabGroups.all.find((g) => g.viewColumn === viewColumn);
  const tab = group && findTextTab(group, key);
  if (!tab || !tab.isActive || sourceUris.has(key) || switching.has(key)) return;
  // A viewer closed a moment ago means "Reopen Editor With > Text Editor": the user asked for the text.
  if (tab.isDirty || Date.now() - (viewerClosedAt.get(key) || 0) < REOPEN_WINDOW_MS) {
    sourceUris.add(key);
    return;
  }
  if (!vscode.workspace.getConfiguration('mdReaderRtl').get('openByDefault', true)) return;

  switching.add(key);
  try {
    await vscode.commands.executeCommand('vscode.openWith', uri, VIEW_TYPE, {
      viewColumn,
      preview: tab.isPreview,
      preserveFocus: !group.isActive,
    });
    // The open command can replace VS Code's public group and tab handles.
    const updated = vscode.window.tabGroups.all.find((entry) => entry.viewColumn === viewColumn);
    const active = updated?.activeTab?.input;
    // The user can reopen as text while this command is settling.
    if (!(active instanceof vscode.TabInputCustom) || active.viewType !== VIEW_TYPE || active.uri.toString() !== key) return;
    const leftover = findTextTab(updated, key);
    if (leftover && !leftover.isDirty && !sourceUris.has(key)) await vscode.window.tabGroups.close(leftover, true);
  } catch (error) {
    console.warn('Md Reader RTL could not switch this editor tab:', error);
  } finally {
    switching.delete(key);
  }
}

function onTabsChanged(event) {
  const closedSources = new Set(event.closed
    .filter((tab) => tab.input instanceof vscode.TabInputText)
    .map((tab) => tab.input.uri.toString()));
  for (const tab of event.closed) {
    const input = tab.input;
    if (input instanceof vscode.TabInputCustom && input.viewType === VIEW_TYPE) {
      const key = input.uri.toString();
      if (!sourceUris.has(key) && !closedSources.has(key)) viewerClosedAt.set(key, Date.now());
    } else if (input instanceof vscode.TabInputText) {
      const key = input.uri.toString();
      if (!vscode.window.tabGroups.all.some((group) => findTextTab(group, key))) {
        sourceUris.delete(key);
        viewerClosedAt.delete(key);
      }
    }
  }
  for (const tab of [...event.opened, ...event.changed]) {
    if (tab.isActive && isMarkdownTextTab(tab)) {
      const { uri } = tab.input;
      const { viewColumn } = tab.group;
      setTimeout(() => switchToViewer(uri, viewColumn), SWITCH_DELAY_MS);
    }
  }
}

function activeTabUri() {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input && input.uri instanceof vscode.Uri ? input.uri : undefined;
}

function activate(context) {
  const provider = new Provider(context);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider(VIEW_TYPE, provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true,
    }),
    vscode.commands.registerCommand('mdReaderRtl.editSource', (uri) => {
      const target = uri || activeTabUri();
      if (target) return editSource(target);
    }),
    vscode.commands.registerCommand('mdReaderRtl.openViewer', (uri) => {
      const target = uri || activeTabUri();
      if (target) return vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE);
    }),
    vscode.window.tabGroups.onDidChangeTabs((event) => {
      provider.pruneFileSessions();
      onTabsChanged(event);
    })
  );
  // Tabs already open when the extension starts.
  for (const group of vscode.window.tabGroups.all) {
    const tab = group.activeTab;
    if (tab && isMarkdownTextTab(tab)) switchToViewer(tab.input.uri, group.viewColumn);
  }
  return {
    getLastRender: () => provider.lastRender,
    isRendererLoaded: () => Boolean(renderer),
  };
}

function deactivate() {}

module.exports = { activate, deactivate };
