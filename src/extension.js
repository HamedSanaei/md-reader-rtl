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
const { EXTENSION_ID, checkMarketplaceUpdate, isTrustedReleaseUrl, shouldNotifyUpdate } = require('./updates');

const VIEW_TYPE = 'mdReaderRtl.viewer';
const RENDER_DELAY_MS = 150;
const MARKDOWN_FILE = /\.(md|markdown)$/i;
const sourceUris = new Set(); // Selected text tabs stay text until that tab closes.
const MAX_RECOVERY_SESSIONS = 24;
const MAX_DOCUMENT_SESSIONS = 4;
const UPDATE_DISMISSED_KEY = 'lastDismissedUpdateVersion';
const UPDATE_CACHE_KEY = 'updateCheckCache';
let renderer;
let startupUpdateChecked = false;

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
    this.visualSessions = new Map();
    this.lastVisualContext = { active: null, canUndo: null, canRedo: null };
    this.syncVisualContext();
    context.subscriptions.push(this.printFiles);
    const groupsChanged = vscode.window.tabGroups.onDidChangeTabGroups?.(() => {
      this.pruneFileSessions();
      this.syncVisualContext();
    });
    if (groupsChanged) context.subscriptions.push(groupsChanged);
    context.subscriptions.push({ dispose: () => {
      for (const session of this.fileSessions.values()) session.dispose();
      this.fileSessions.clear();
      this.visualSessions.clear();
      this.panels.clear();
      this.syncVisualContext();
    } });
  }

  activeVisualPanel() {
    const activeGroup = vscode.window.tabGroups?.activeTabGroup;
    const activeTab = activeGroup?.activeTab;
    if (activeTab) {
      const input = activeTab.input;
      if (!(input instanceof vscode.TabInputCustom) || input.viewType !== VIEW_TYPE) return null;
      const uri = input.uri.toString();
      return [...this.panels].find((entry) =>
        !entry.disposed && entry.panel.active && entry.key === uri && entry.panel.viewColumn === activeGroup.viewColumn
      ) || [...this.panels].find((entry) =>
        !entry.disposed && entry.panel.active && entry.key === uri
      ) || null;
    }
    return [...this.panels].find((entry) => !entry.disposed && entry.panel.active) || null;
  }

  syncVisualContext() {
    const current = this.activeVisualPanel();
    const next = current?.visualState?.active
      ? { active: true, canUndo: Boolean(current.visualState.canUndo), canRedo: Boolean(current.visualState.canRedo) }
      : { active: false, canUndo: false, canRedo: false };
    const entries = [
      ['active', 'mdReaderRtl.visualEditorActive'],
      ['canUndo', 'mdReaderRtl.visualCanUndo'],
      ['canRedo', 'mdReaderRtl.visualCanRedo'],
    ];
    for (const [field, contextKey] of entries) {
      if (this.lastVisualContext[field] === next[field]) continue;
      this.lastVisualContext[field] = next[field];
      void Promise.resolve(vscode.commands.executeCommand('setContext', contextKey, next[field])).catch(() => {});
    }
  }

  runVisualHistoryCommand(action) {
    if (action !== 'editorUndo' && action !== 'editorRedo') return false;
    const current = this.activeVisualPanel();
    if (!current || !current.ready || current.disposed || !current.visualState?.active) return false;
    const allowed = action === 'editorUndo' ? current.visualState.canUndo : current.visualState.canRedo;
    if (!allowed) return false;
    void Promise.resolve(current.panel.webview.postMessage({ type: 'editorIntent', action })).catch(() => {});
    return true;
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
      if (key === 'checkForUpdates') {
        await config.update(key, value, vscode.ConfigurationTarget.Global);
        continue;
      }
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
    const { FileNavigation, canonicalRoot, readLinkSource, boundedLinkSource } = require('./file-navigation');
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
        return open ? boundedLinkSource(open.getText()) : readLinkSource(target);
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
    let lastAck;
    let lastSaveResult;
    let activeEditRequest = null;
    let activeSaveRequest = null;
    let saving = false;
    const editorAvailable = document.uri.scheme === 'file' && MARKDOWN_FILE.test(document.uri.fsPath);
    const tellEditor = (data) => {
      if (!item.disposed) {
        // A closed or hidden webview may not receive any reply. Snapshots live in the host.
        void Promise.resolve(webview.postMessage(data)).catch(() => {});
      }
    };
    const recoverable = () => [...this.visualSessions.values()].find((session) =>
      session.key === key && !session.owner && !session.applying && session.draft);
    const showRecovery = () => tellEditor({ type: 'editorRecovery', session: recoverable()?.id });
    const publishRecovery = () => {
      for (const view of this.panels) if (view.key === key && view.ready) view.showRecovery();
    };
    const releaseSession = () => {
      if (item.visualState.active || item.visualState.canUndo || item.visualState.canRedo) {
        item.visualState = { active: false, canUndo: false, canRedo: false };
        this.syncVisualContext();
      }
      if (!editorSession) return;
      editorSession.owner = null;
      if (!editorSession.draft && !editorSession.applying) this.visualSessions.delete(editorSession.id);
      editorSession = lastAck = lastSaveResult = null;
      activeEditRequest = activeSaveRequest = null;
      publishRecovery();
    };
    const reportEditor = (name) => tellEditor({
      type: 'status', value: this.hostMessage(this.settings(document), name),
    });
    const editorState = (extra = {}) => {
      if (!editorSession || item.disposed) return;
      const { normalizeSource } = require('./editing');
      const source = normalizeSource(document.getText());
      if (editorSession.draft?.value === source && !editorSession.draft.attempt && !editorSession.applying) editorSession.draft = null;
      tellEditor({
        type: 'editorState', session: editorSession.id, revision: document.version,
        source, dirty: document.isDirty, ...extra,
      });
    };
    const acknowledge = (message, accepted) => {
      lastAck = { session: message.session, request: message.request, accepted };
      editorState({ request: message.request, accepted });
    };
    const applyEditorChange = async (message) => {
      const session = editorSession;
      if (!session || message.session !== session.id) return;
      const { applicableChange, applyChange, normalizeSource, physicalOffset } = require('./editing');
      const raw = document.getText();
      const source = normalizeSource(raw);
      if (message.revision !== document.version || message.sequence !== session.sequence ||
          !session.draft || session.draft.attempt || !applicableChange(source, message.change) ||
          this.editingDocuments.has(key)) {
        acknowledge(message, false);
        return;
      }
      const change = message.change;
      const proposed = applyChange(source, change);
      if (session.draft.value !== proposed) { acknowledge(message, false); return; }
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(
        document.positionAt(physicalOffset(raw, change.start)),
        document.positionAt(physicalOffset(raw, change.end)),
      ), change.text);
      let accepted = false;
      this.editingDocuments.add(key);
      session.applying = true;
      activeEditRequest = message.request;
      try {
        accepted = await vscode.workspace.applyEdit(edit) &&
          normalizeSource(document.getText()) === proposed;
      } catch {
        accepted = false;
      } finally {
        this.editingDocuments.delete(key);
        session.applying = false;
        if (activeEditRequest === message.request) activeEditRequest = null;
        if (accepted && session.draft?.value === proposed && !session.draft.attempt) session.draft = null;
        if (editorSession === session) acknowledge(message, accepted);
        else if (!session.draft) this.visualSessions.delete(session.id);
        for (const view of this.panels) if (view !== item && view.key === key) view.editorState();
        publishRecovery();
      }
    };
    const editorBusy = () => Boolean(editorSession?.draft || this.editingDocuments.has(key));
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
      key, panel, get ready() { return ready; }, update, editorState, showRecovery,
      files: null,
      visualState: { active: false, canUndo: false, canRedo: false },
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
      if (panel.active) {
        update(true);
        editorState(lastAck && lastAck.session === editorSession?.id ? { request: lastAck.request, accepted: lastAck.accepted } : {});
        showRecovery();
      }
      else item.files = null;
      this.syncVisualContext();
    });
    panel.onDidDispose(() => {
      item.disposed = true;
      clearTimeout(timer);
      viewChanges.dispose();
      changes.dispose();
      settingsChanges.dispose();
      this.panels.delete(item);
      releaseSession();
      this.pruneFileSessions();
      this.syncVisualContext();
    });

    webview.onDidReceiveMessage(async (message) => {
      if (item.disposed || !validMessage(message)) return;
      const config = vscode.workspace.getConfiguration('mdReaderRtl', document.uri);
      try {
        switch (message.type) {
          case 'ready':
            if (ready) releaseSession();
            ready = true;
            cache = undefined;
            update();
            showRecovery();
            break;
          case 'setPreferences':
            await this.setPreferences(config, message.value);
            update();
            break;
          case 'fileTree':
            if (['open', 'back', 'forward'].includes(message.action) && editorBusy()) {
              reportEditor('editorPending');
              break;
            }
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
            if (editorBusy()) { reportEditor('editorPending'); break; }
            if (allowedLinks.has(message.href)) await this.openLink(resolve, message.href, panel, document, root);
            break;
          case 'editSource':
            if (this.editingDocuments.has(key) || saving) { reportEditor('editorPending'); break; }
            await editSource(document.uri);
            break;
          case 'editorMode':
            if (editorAvailable && message.value === 'visual') {
              const { MAX_VISUAL_LENGTH } = require('./editing');
              const source = document.getText();
              if (source.length > MAX_VISUAL_LENGTH) {
                reportEditor('editorVisualBudget');
                await editSource(document.uri);
                break;
              }
              if (source.includes('\0')) { reportEditor('editorUnavailable'); break; }
              if (!editorSession) {
                const siblings = [...this.visualSessions.values()].filter((entry) => entry.key === key).length;
                if (this.visualSessions.size >= MAX_RECOVERY_SESSIONS || siblings >= MAX_DOCUMENT_SESSIONS) {
                  reportEditor('editorRecoveryFull');
                  break;
                }
                editorSession = { id: crypto.randomUUID(), key, owner: panel, sequence: 0, draft: null, applying: false };
                this.visualSessions.set(editorSession.id, editorSession);
              }
              editorState({ mode: 'visual' });
            } else if (editorSession && message.value === 'reader' && !editorBusy()) {
              item.visualState = { active: false, canUndo: false, canRedo: false };
              this.syncVisualContext();
              editorState({ mode: 'reader' });
            }
            break;
          case 'editorHistoryState':
            item.visualState = {
              active: Boolean(editorSession && message.active),
              canUndo: Boolean(editorSession && message.active && message.canUndo),
              canRedo: Boolean(editorSession && message.active && message.canRedo),
            };
            this.syncVisualContext();
            break;
          case 'editorDraft':
            if (editorSession?.id === message.session && message.sequence > editorSession.sequence) {
              editorSession.sequence = message.sequence;
              const { normalizeSource } = require('./editing');
              editorSession.draft = !editorSession.applying && !message.attempt &&
                message.value === normalizeSource(document.getText()) ? null :
                { value: message.value, attempt: message.attempt, revision: message.revision };
              tellEditor({
                type: 'editorDraftReceipt', session: message.session, sequence: message.sequence,
                retained: Boolean(editorSession.draft),
              });
            }
            break;
          case 'editorDiscardDraft':
            if (editorSession?.id === message.session && !editorSession.applying) editorSession.draft = null;
            break;
          case 'editorRecover': {
            const recovered = recoverable();
            if (!recovered || recovered.id !== message.session) break;
            const { buildRecoveryPayload } = require('./editing');
            const { value, attempt, revision } = recovered.draft;
            const content = buildRecoveryPayload({ session: recovered.id, revision, markdown: value, attempt });
            if (message.action === 'copy') await vscode.env.clipboard.writeText(content);
            else if (message.action === 'open') {
              const buffer = await vscode.workspace.openTextDocument({ content, language: attempt ? 'json' : 'markdown' });
              await vscode.window.showTextDocument(buffer, { viewColumn: vscode.ViewColumn.Beside, preview: false });
            } else {
              this.visualSessions.delete(recovered.id);
              publishRecovery();
            }
            break;
          }
          case 'editorEdit':
            await applyEditorChange(message);
            break;
          case 'editorSave': {
            let result = 'stale';
            if (editorSession?.id === message.session && document.version === message.revision && !editorBusy() && !saving) {
              saving = true;
              activeSaveRequest = message.request;
              try {
                const saved = await document.save();
                result = saved || !document.isDirty ? 'saved' : 'failed';
              } catch {
                result = 'failed';
              } finally {
                saving = false;
                if (activeSaveRequest === message.request) activeSaveRequest = null;
              }
            }
            editorState();
            lastSaveResult = { type: 'editorSaveResult', session: message.session, request: message.request, result };
            tellEditor(lastSaveResult);
            break;
          }
          case 'editorSync':
            if (editorSession?.id !== message.session) {
              tellEditor({ type: 'editorSyncStatus', session: message.session, state: 'stale' });
              break;
            }
            if (message.editRequest) {
              if (editorSession.applying && activeEditRequest === message.editRequest) {
                tellEditor({ type: 'editorSyncStatus', session: message.session, editRequest: message.editRequest, state: 'pending' });
              } else {
                const matched = lastAck?.session === message.session && lastAck.request === message.editRequest;
                editorState(matched ? { request: lastAck.request, accepted: lastAck.accepted } : { request: message.editRequest, accepted: false });
              }
            }
            if (message.saveRequest) {
              if (saving && activeSaveRequest === message.saveRequest) {
                tellEditor({ type: 'editorSyncStatus', session: message.session, saveRequest: message.saveRequest, state: 'pending' });
              } else {
                const result = lastSaveResult?.session === message.session && lastSaveResult.request === message.saveRequest ?
                  lastSaveResult.result : 'stale';
                tellEditor({ type: 'editorSaveResult', session: message.session, request: message.saveRequest, result });
              }
            }
            break;
          case 'editorCopyDraft': {
            let ok = false;
            if (editorSession?.id === message.session) {
              try {
                await vscode.env.clipboard.writeText(message.value);
                ok = true;
              } catch {
                ok = false;
              }
            }
            tellEditor({ type: 'editorCopyResult', session: message.session, request: message.request, ok });
            break;
          }
          case 'print':
            if (!editorBusy() && cache && message.revision === cache.version && cache.version === document.version && lastSettings) {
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

function currentExtensionVersion(context) {
  const fromContext = context?.extension?.packageJSON?.version;
  if (typeof fromContext === 'string' && fromContext) return fromContext;
  try {
    return JSON.parse(fs.readFileSync(vscode.Uri.joinPath(context.extensionUri, 'package.json').fsPath, 'utf8')).version;
  } catch {
    return '';
  }
}

function localizedMessage(provider, key) {
  const config = vscode.workspace.getConfiguration('mdReaderRtl');
  const language = config.get('language', 'auto');
  const settings = { language, ui: languagePayload(language, vscode.env?.language) };
  return provider.hostMessage(settings, key);
}

async function runUpdateCheck(context, provider, { manual = false, fetchImpl } = {}) {
  const config = vscode.workspace.getConfiguration('mdReaderRtl');
  if (!manual) {
    if (startupUpdateChecked || process.env.MD_READER_DISABLE_UPDATE_CHECK === '1') return null;
    if (!config.get('checkForUpdates', true)) return null;
    startupUpdateChecked = true;
  }
  const currentVersion = currentExtensionVersion(context);
  if (!currentVersion) return null;
  const cached = context.globalState.get(UPDATE_CACHE_KEY, null);
  const result = await checkMarketplaceUpdate({
    currentVersion,
    etag: cached?.etag,
    cached,
    fetchImpl,
  });

  if (result.status === 'update-available' || result.status === 'up-to-date') {
    await context.globalState.update(UPDATE_CACHE_KEY, {
      etag: result.etag || cached?.etag || null,
      latestVersion: result.latestVersion,
    });
  }

  if (result.status === 'error') {
    if (manual) {
      await vscode.window.showWarningMessage(localizedMessage(provider, 'updateFailed'));
    }
    return result;
  }

  if (result.status === 'up-to-date') {
    if (manual) {
      const text = localizedMessage(provider, 'updateUpToDate').replace('{current}', currentVersion);
      await vscode.window.showInformationMessage(text);
    }
    return result;
  }

  const dismissedVersion = context.globalState.get(UPDATE_DISMISSED_KEY, null);
  if (!shouldNotifyUpdate({ result, dismissedVersion, manual })) {
    return result;
  }

  const message = localizedMessage(provider, 'updateAvailable')
    .replace('{latest}', result.latestVersion)
    .replace('{current}', currentVersion);
  const updateLabel = localizedMessage(provider, 'updateAction');
  const notesLabel = localizedMessage(provider, 'updateReleaseNotes');
  const laterLabel = localizedMessage(provider, 'updateLater');
  const disableLabel = localizedMessage(provider, 'updateDisable');
  const choice = await vscode.window.showInformationMessage(message, updateLabel, notesLabel, laterLabel, disableLabel);

  if (choice === updateLabel) {
    try {
      await vscode.commands.executeCommand('extension.open', EXTENSION_ID);
    } catch {
      if (isTrustedReleaseUrl(result.actionUrl)) {
        await vscode.env.openExternal(vscode.Uri.parse(result.actionUrl));
      }
    }
  } else if (choice === notesLabel) {
    if (isTrustedReleaseUrl(result.releaseNotesUrl)) {
      await vscode.env.openExternal(vscode.Uri.parse(result.releaseNotesUrl));
    }
  } else if (choice === disableLabel) {
    await config.update('checkForUpdates', false, vscode.ConfigurationTarget.Global);
  } else {
    // Selecting Later or dismissing the notification remembers this version without disabling future checks.
    await context.globalState.update(UPDATE_DISMISSED_KEY, result.latestVersion);
  }
  return result;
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
    vscode.commands.registerCommand('mdReaderRtl.visualUndo', () => provider.runVisualHistoryCommand('editorUndo')),
    vscode.commands.registerCommand('mdReaderRtl.visualRedo', () => provider.runVisualHistoryCommand('editorRedo')),
    vscode.commands.registerCommand('mdReaderRtl.checkForUpdates', () => runUpdateCheck(context, provider, { manual: true })),
    vscode.window.tabGroups.onDidChangeTabs((event) => {
      provider.pruneFileSessions();
      provider.syncVisualContext();
      onTabsChanged(event);
    })
  );
  // Tabs already open when the extension starts.
  for (const group of vscode.window.tabGroups.all) {
    const tab = group.activeTab;
    if (tab && isMarkdownTextTab(tab)) switchToViewer(tab.input.uri, group.viewColumn);
  }
  // Perform at most one non-blocking startup update check per extension-host process.
  void runUpdateCheck(context, provider, { manual: false }).catch(() => {});
  return {
    getLastRender: () => provider.lastRender,
    isRendererLoaded: () => Boolean(renderer),
    getVisualContext: () => ({ ...provider.lastVisualContext }),
    checkForUpdates: (options) => runUpdateCheck(context, provider, options),
  };
}

function deactivate() {}

module.exports = { activate, deactivate };
