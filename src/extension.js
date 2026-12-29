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
    context.subscriptions.push(this.printFiles);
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

  fileNavigation(document, column, root, visit = false) {
    const { FileNavigation, canonicalRoot, readLinkSource, MAX_LINK_SOURCE } = require('./file-navigation');
    const folder = canonicalRoot(root?.fsPath);
    if (!folder) return null;
    const file = fs.realpathSync(document.uri.fsPath);
    let session = this.fileSessions.get(column);
    if (!session || (session.root !== folder && session.current?.file !== file)) {
      session = new FileNavigation(folder, (target) => {
        const open = vscode.workspace.textDocuments.find((entry) =>
          entry.uri.scheme === 'file' && path.relative(entry.uri.fsPath, target) === '');
        return open?.getText().slice(0, MAX_LINK_SOURCE) ?? readLinkSource(target);
      }, (text) => loadRenderer().markdownLinks(text),
      vscode.workspace.getWorkspaceFolder(document.uri) ? () => folder : path.dirname);
      this.fileSessions.set(column, session);
    }
    if (visit && session.current?.file !== file) session.record(file);
    return session;
  }

  async handleFileTree(document, panel, root, message) {
    if (panel.active === false) return;
    const session = this.fileNavigation(document, panel.viewColumn, root, true);
    if (!session) {
      panel.webview.postMessage({ type: 'fileTree', request: message.request });
      return;
    }
    const { action, mode, id, request } = message;
    if (action === 'hide') { session.visible = false; return; }
    session.visible = true;
    const entry = action === 'open' ? session.open(mode, id) :
      action === 'back' || action === 'forward' ? session.step(action === 'back' ? -1 : 1) : undefined;
    if (entry) {
      const previousIndex = session.index;
      const history = session.history.slice();
      if (entry.index !== undefined) session.index = entry.index;
      else session.record(entry.file, entry.fragment);
      try {
        await this.openReader(vscode.Uri.file(entry.file), entry.fragment, panel.viewColumn);
      } catch (error) {
        session.index = previousIndex;
        session.history = history;
        throw error;
      }
    }
    const tree = await session.list(mode, action, id);
    panel.webview.postMessage({ type: 'fileTree', request, ...tree });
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
    let allowedLinks = new Set();
    const update = () => {
      if (!ready) return;
      const settings = this.settings(document);
      const session = this.fileSessions.get(panel.viewColumn);
      const fileNavigationOpen = Boolean(session?.visible && root &&
        (session.root === root.fsPath || session.current?.file === document.uri.fsPath));
      if (cache?.version === document.version && cache.mode === settings.mode) {
        webview.postMessage({ type: 'settings', fileNavigationOpen, ...settings });
      } else {
        const rendered = this.renderDocument(document, settings.mode, resolve, (uri) => webview.asWebviewUri(uri).toString());
        cache = { version: document.version, mode: settings.mode, ...rendered };
        allowedLinks = new Set(rendered.links || []);
        this.lastRender = { uri: key, ...rendered, settings };
        webview.postMessage({
          type: 'render', html: rendered.html, dir: rendered.dir, headings: rendered.headings,
          revision: document.version, fileNavigationOpen, ...settings,
        });
      }
      lastSettings = settings;
      this.showPendingAnchor(key, panel.viewColumn, webview);
    };

    const item = { key, panel, get ready() { return ready; }, update };
    this.panels.add(item);
    const changes = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() !== key) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (root) {
          try {
            const canonical = fs.realpathSync(document.uri.fsPath);
            for (const session of this.fileSessions.values()) {
              if (session.root === root.fsPath) session.documentChanged(canonical);
            }
          } catch {} // A file may be removed while its editor stays open.
        }
        update();
      }, RENDER_DELAY_MS);
    });
    const settingsChanges = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('mdReaderRtl', document.uri)) update();
    });
    panel.onDidDispose(() => {
      clearTimeout(timer);
      changes.dispose();
      settingsChanges.dispose();
      this.panels.delete(item);
    });

    webview.onDidReceiveMessage(async (message) => {
      if (!validMessage(message)) return;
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
            await this.handleFileTree(document, panel, root, message);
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
            if (allowedLinks.has(message.href)) await this.openLink(resolve, message.href, panel.viewColumn, document, root);
            break;
          case 'editSource':
            await editSource(document.uri);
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
        if (message.type === 'fileTree') webview.postMessage({ type: 'fileTree', request: message.request });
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

  async openLink(resolve, href, column, document, root) {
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
      const session = this.fileNavigation(document, column, root, true);
      const history = session?.history.slice();
      const index = session?.index;
      session?.record(file, fragment);
      try {
        await this.openReader(target, fragment || undefined, column);
      } catch (error) {
        if (session) { session.history = history; session.index = index; }
        throw error;
      }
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
    vscode.window.tabGroups.onDidChangeTabs(onTabsChanged)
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
