'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeTheme,
  protocol,
  session,
  shell: electronShell,
} = require('electron');

const { classifyLink, splitLink } = require('../src/policy');
const { localPaths } = require('../src/resources');
const { localization, languagePayload } = require('../src/i18n');
const { FONT_SIZE } = require('../src/settings');
const { shell: renderShellHtml } = require('../src/shell');
const { printPage } = require('../src/print');
const { isDiagramImage } = require('../src/diagram-policy');
const { isTrustedReleaseUrl, shouldNotifyUpdate } = require('../src/updates');
const { checkGitHubDesktopUpdate, detectLinuxDistro } = require('./lib/updates');
const { DesktopConfigStore } = require('./lib/config');
const {
  APP_INDEX_URL,
  APP_ORIGIN,
  APP_SCHEME,
  MARKDOWN_FILE,
  desktopCsp,
  desktopPrintCsp,
  extractCliMarkdownPath,
  isAllowedNetworkRequest,
  isTrustedSender,
  resolveStaticAppAsset,
  revalidateLocalRaster,
  scopePrintImageUrls,
  validDesktopMessage,
  validateLocalMarkdownFile,
} = require('./lib/security');

const WATCH_DEBOUNCE_MS = 200;
const PRINT_READY_TIMEOUT_MS = 10_000;
const appRoot = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, '..');
const assetsRoot = path.join(appRoot, 'assets');
const preloadPath = path.join(appRoot, 'preload.js');
const iconPath = path.join(assetsRoot, 'media', 'icon.png');

let rendererModule;
function loadRenderer() {
  rendererModule ??= require('./render');
  return rendererModule;
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

const windows = new Map();
const editSessions = new Map();
const printSnapshots = new Map();
let configStore;
let nextWindowId = 1;
let startupUpdateChecked = false;
let activeUpdateNotification = null;
let linuxDistroCache = null;

function readLinuxDistro() {
  if (process.platform !== 'linux') return 'unknown';
  if (linuxDistroCache !== null) return linuxDistroCache;
  try {
    linuxDistroCache = detectLinuxDistro(fs.readFileSync('/etc/os-release', 'utf8'));
  } catch {
    linuxDistroCache = 'unknown';
  }
  return linuxDistroCache;
}

function broadcast(payload) {
  for (const entry of windows.values()) {
    if (entry.ready) send(entry, payload);
  }
}

async function runDesktopUpdateCheck({ manual = false, fetchImpl } = {}) {
  if (!configStore) return null;
  if (!manual) {
    if (startupUpdateChecked || process.env.MD_READER_DISABLE_UPDATE_CHECK === '1') return null;
    if (!configStore.data.checkForUpdates) return null;
    startupUpdateChecked = true;
  }
  const currentVersion = app.getVersion();
  const cached = configStore.data.updateCache;
  const result = await checkGitHubDesktopUpdate({
    currentVersion,
    etag: cached?.etag,
    cached,
    platform: process.platform,
    arch: process.arch,
    linuxDistro: readLinuxDistro(),
    isWindowsStore: Boolean(process.windowsStore),
    fetchImpl,
  });

  if (result.status === 'managed') {
    if (manual) {
      const target = [...windows.values()][0];
      if (target) send(target, { type: 'status', value: desktopLocale().t('updateStoreManaged'), visible: true });
    }
    return result;
  }

  if (result.status === 'update-available' || result.status === 'up-to-date') {
    safeSavePreference(null, () => configStore.setUpdateCache({
      etag: result.etag || cached?.etag || null,
      latestVersion: result.latestVersion,
      downloadUrl: result.downloadUrl || cached?.downloadUrl || null,
      releaseNotesUrl: result.releaseNotesUrl || cached?.releaseNotesUrl || null,
      packageKind: result.packageKind || cached?.packageKind || null,
      assetName: result.assetName || cached?.assetName || null,
    }));
  }

  if (result.status === 'error') {
    if (manual) {
      const target = [...windows.values()][0];
      if (target) send(target, { type: 'status', value: desktopLocale().t('updateFailed'), visible: true });
    }
    return result;
  }

  if (result.status === 'up-to-date' || result.status === 'ignored') {
    if (manual) {
      const target = [...windows.values()][0];
      if (target) {
        send(target, {
          type: 'status',
          value: desktopLocale().t('updateUpToDate').replace('{current}', currentVersion),
          visible: true,
        });
      }
    }
    return result;
  }

  const dismissedVersion = configStore.data.lastDismissedUpdateVersion;
  if (!shouldNotifyUpdate({ result, dismissedVersion, manual })) {
    return result;
  }

  activeUpdateNotification = {
    currentVersion,
    latestVersion: result.latestVersion,
    downloadUrl: result.downloadUrl,
    releaseNotesUrl: result.releaseNotesUrl,
    packageKind: result.packageKind,
    assetName: result.assetName,
  };
  broadcast({ type: 'updateAvailable', ...activeUpdateNotification });
  return result;
}

async function handleUpdateAction(state, message) {
  const version = message.version || activeUpdateNotification?.latestVersion;
  if (message.action === 'open') {
    const url = activeUpdateNotification?.downloadUrl;
    if (isTrustedReleaseUrl(url)) {
      try {
        await electronShell.openExternal(url);
      } catch {
        status(state, 'externalFailed');
      }
    }
    return;
  }
  if (message.action === 'notes') {
    const url = activeUpdateNotification?.releaseNotesUrl;
    if (isTrustedReleaseUrl(url)) {
      try {
        await electronShell.openExternal(url);
      } catch {
        status(state, 'externalFailed');
      }
    }
    return;
  }
  if (message.action === 'later' || message.action === 'dismiss') {
    if (version) safeSavePreference(state, () => configStore.setDismissedUpdateVersion(version));
    activeUpdateNotification = null;
    broadcast({ type: 'updateHidden' });
    return;
  }
  if (message.action === 'disable') {
    safeSavePreference(state, () => configStore.setPreferences({ checkForUpdates: false }));
    activeUpdateNotification = null;
    broadcast({ type: 'updateHidden' });
    for (const entry of windows.values()) sendSettingsUpdate(entry);
  }
}

function desktopLocale() {
  return localization(configStore?.data.language, app.getPreferredSystemLanguages()[0] || app.getLocale());
}

function status(state, key) {
  send(state, { type: 'status', value: desktopLocale().t(key) });
}

function settingsFor(file) {
  const settings = configStore.settingsFor(file);
  return { ...settings, ui: languagePayload(settings.language, app.getPreferredSystemLanguages()[0] || app.getLocale()) };
}

function systemTheme() {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function securityHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extra,
  };
}

async function serveValidatedRaster(tokenEntry) {
  const verified = revalidateLocalRaster(tokenEntry);
  if (!verified) return new Response('Not found', { status: 404 });
  try {
    const data = await fs.promises.readFile(verified.filePath);
    return new Response(data, {
      status: 200,
      headers: securityHeaders({ 'Content-Type': verified.mime }),
    });
  } catch {
    return new Response('Not found', { status: 404 });
  }
}

function registerProtocol() {
  protocol.handle(APP_SCHEME, async (request) => {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Bad request', { status: 400 });
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405 });
    }

    if (url.hostname === 'app') {
      if (url.pathname === '/index.html') {
        const nonce = crypto.randomBytes(16).toString('base64url');
        const html = renderShellHtml({
          css: `${APP_ORIGIN}/media/viewer.css`,
          katexCss: `${APP_ORIGIN}/dist/katex/katex.min.css`,
          js: `${APP_ORIGIN}/media/viewer.js`,
          navigation: `${APP_ORIGIN}/media/navigation.js`,
          diagrams: `${APP_ORIGIN}/dist/diagrams.js`,
          editor: `${APP_ORIGIN}/dist/editor.js`,
          nonce,
          csp: desktopCsp(nonce),
          host: 'desktop',
          ui: desktopLocale(),
        });
        return new Response(html, {
          status: 200,
          headers: securityHeaders({ 'Content-Type': 'text/html; charset=utf-8' }),
        });
      }
      const asset = resolveStaticAppAsset(url.pathname, assetsRoot);
      if (!asset) return new Response('Not found', { status: 404 });
      try {
        const data = await fs.promises.readFile(asset.filePath);
        return new Response(data, {
          status: 200,
          headers: securityHeaders({ 'Content-Type': asset.mime }),
        });
      } catch {
        return new Response('Not found', { status: 404 });
      }
    }

    if (url.hostname === 'doc') {
      const match = /^\/(\d+)\/([a-f0-9]{24})$/.exec(url.pathname);
      if (!match) return new Response('Not found', { status: 404 });
      const state = windows.get(Number(match[1]));
      return serveValidatedRaster(state?.imageTokens.get(match[2]));
    }

    if (url.hostname === 'print-doc') {
      const match = /^\/([a-f0-9]{24})\/([a-f0-9]{24})$/.exec(url.pathname);
      if (!match) return new Response('Not found', { status: 404 });
      const snap = printSnapshots.get(match[1]);
      return serveValidatedRaster(snap?.imageTokens.get(match[2]));
    }

    if (url.hostname === 'print') {
      const match = /^\/([a-f0-9]{24})$/.exec(url.pathname);
      if (!match) return new Response('Not found', { status: 404 });
      const snap = printSnapshots.get(match[1]);
      if (!snap || snap.served) return new Response('Not found', { status: 404 });
      snap.served = true;
      return new Response(snap.html, {
        status: 200,
        headers: securityHeaders({ 'Content-Type': 'text/html; charset=utf-8' }),
      });
    }

    return new Response('Not found', { status: 404 });
  });
}

function hardenSession() {
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !isAllowedNetworkRequest(details.url) });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (_event, item, webContents) => {
    const url = item.getURL();
    if (!isDiagramImage(url)) {
      item.cancel();
      return;
    }
    const win = BrowserWindow.fromWebContents(webContents);
    const suggested = item.getFilename().replace(/[^A-Za-z0-9._-]/g, '_') || 'diagram.svg';
    const fileName = suggested.endsWith('.svg') ? suggested : `${suggested}.svg`;
    item.setSaveDialogOptions({
      title: desktopLocale().t('saveMermaid'),
      defaultPath: fileName,
      filters: [{ name: desktopLocale().t('saveSvg'), extensions: ['svg'] }],
    });
    if (win) {
      item.once('done', (_e, downloadState) => {
        if (downloadState === 'completed' && !win.isDestroyed()) {
          win.webContents.send('md-reader:message', { type: 'status', value: desktopLocale().t('svgSaved') });
        }
      });
    }
  });
}

function send(state, payload) {
  if (state && state.window && !state.window.isDestroyed()) {
    state.window.webContents.send('md-reader:message', payload);
  }
}

function safeSavePreference(state, updateFn) {
  try {
    updateFn();
  } catch {
    status(state, 'saveFailed');
  }
}

function stopWatcher(state) {
  clearTimeout(state.watchTimer);
  state.watchTimer = null;
  if (state.watcher) {
    try { state.watcher.close(); } catch {}
    state.watcher = null;
  }
}

function watchDocument(state, filePath) {
  stopWatcher(state);
  try {
    state.watcher = fs.watch(path.dirname(filePath), (_event, filename) => {
      if (filename && String(filename).toLowerCase() !== path.basename(filePath).toLowerCase()) return;
      clearTimeout(state.watchTimer);
      state.watchTimer = setTimeout(() => {
        if (state.filePath === filePath && !state.window.isDestroyed()) {
          const session = editSessions.get(filePath);
          if (session) {
            if (session.refresh()) refreshDraft(session);
            else publishDraft(session);
          } else {
            refreshDocument(state, { refreshFiles: true });
          }
        }
      }, WATCH_DEBOUNCE_MS);
    });
    state.watcher.on('error', () => stopWatcher(state));
  } catch {
    state.watcher = null;
  }
}

function refreshDocument(state, options = {}) {
  const file = state.filePath;
  if (!file) return false;
  const session = editSessions.get(file);
  if (session && options.text === undefined) {
    session.refresh();
    publishDraft(session);
  }
  return renderFile(state, file, { ...options, preserveAnchor: true, text: options.text ?? session?.raw });
}

function renderFile(state, filePath, options = {}) {
  const approved = options.preserveAnchor && filePath === state.filePath;
  const validated = approved && typeof options.text === 'string' ? filePath : validateLocalMarkdownFile(filePath);
  if (!validated || approved && validated !== filePath || options.expectedCanonical && validated !== options.expectedCanonical) {
    status(state, 'openInvalid');
    return false;
  }
  const canonical = validated;
  let text;
  try {
    text = options.text ?? editSessions.get(canonical)?.raw ?? fs.readFileSync(canonical, 'utf8');
  } catch {
    status(state, 'readFailed');
    return false;
  }

  const directory = path.dirname(canonical);
  const resolve = approved ? state.resolve : localPaths(directory);
  const settings = settingsFor(canonical);
  const imageTokens = new Map();
  const resolvedImages = new Map();
  const { render } = loadRenderer();

  const rendered = render(text, {
    mode: settings.mode,
    messages: settings.ui.messages,
    resolveImage: (source) => {
      if (!resolvedImages.has(source)) {
        const localFile = resolve(source, true);
        if (localFile) {
          const token = crypto.randomBytes(12).toString('hex');
          imageTokens.set(token, { href: source, resolve, expectedCanonical: localFile });
          resolvedImages.set(source, `${APP_SCHEME}://doc/${state.id}/${token}`);
        } else {
          resolvedImages.set(source, null);
        }
      }
      return resolvedImages.get(source);
    },
  });

  if (!state.files || options.newRoot) {
    const { FileNavigation, canonicalRoot, readLinkSource, boundedLinkSource } = require('../src/file-navigation');
    const root = canonicalRoot(directory);
    state.files?.dispose();
    state.files = new FileNavigation(root, (file) => {
      const draft = editSessions.get(file);
      return draft ? boundedLinkSource(draft.raw) : readLinkSource(file);
    }, (source) => loadRenderer().markdownLinks(source), path.dirname, (file) => {
      const draft = editSessions.get(file);
      return draft ? draft.id + ':' + draft.revision : undefined;
    });
  }
  if (options.historyIndex !== undefined) state.files.position(options.historyIndex);
  else if (!options.preserveAnchor) state.files.record(canonical, options.anchor);
  const switched = state.filePath !== canonical;
  if (switched) detachEditor(state);
  state.filePath = canonical;
  state.resolve = resolve;
  state.imageTokens = imageTokens;
  state.allowedLinks = new Set(rendered.links || []);
  state.revision += 1;
  state.lastRendered = rendered;
  state.renderedEditRevision = editSessions.get(canonical)?.revision ?? 0;
  const refreshFiles = options.refreshFiles === true && settings.fileNavigation === 'linked' && state.lastSource !== text;
  state.lastSource = text;
  state.lastSettings = settings;
  if (!state.window.isDestroyed()) {
    setDocumentTitle(state, editSessions.get(canonical)?.dirty);
  }

  if (!options.preserveAnchor) watchDocument(state, canonical);

  send(state, {
    type: 'render',
    html: rendered.html,
    dir: rendered.dir,
    headings: rendered.headings,
    revision: state.revision,
    editRevision: state.renderedEditRevision,
    editorAvailable: true,
    resetEditor: switched,
    anchor: options.anchor,
    fileContext: state.files.context(),
    ...(refreshFiles ? { refreshFiles } : {}),
    systemTheme: systemTheme(),
    ...settings,
  });
  return true;
}

function setDocumentTitle(state, dirty) {
  state.window.setTitle(`${dirty ? '● ' : ''}${path.basename(state.filePath)} — Md Reader RTL`);
}

function detachEditor(state) {
  const session = state.editSession;
  state.editSession = null;
  state.editMode = 'reader';
  if (session && ![...windows.values()].some((entry) => entry.editSession === session)) {
    clearTimeout(session.previewTimer);
    editSessions.delete(session.file);
    for (const entry of windows.values()) {
      if (entry !== state && entry.filePath === session.file) {
        refreshDocument(entry, { refreshFiles: true });
      }
    }
  }
}

function sendEditor(state, session, extra = {}) {
  send(state, {
    type: 'editorState', session: session.id, revision: session.revision, source: session.text,
    dirty: session.dirty, conflict: session.conflict, ...extra,
  });
}

function publishDraft(session, skip) {
  const dirty = session.dirty;
  for (const entry of windows.values()) {
    if (entry.filePath !== session.file || entry.window.isDestroyed()) continue;
    setDocumentTitle(entry, dirty);
    if (entry !== skip && entry.editSession === session) sendEditor(entry, session);
  }
}

function refreshDraft(session) {
  publishDraft(session);
  clearTimeout(session.previewTimer);
  session.previewTimer = setTimeout(() => {
    if (editSessions.get(session.file) !== session) return;
    for (const entry of windows.values()) {
      if (entry.filePath === session.file && !entry.window.isDestroyed()) {
        refreshDocument(entry, { text: session.raw, refreshFiles: true });
      }
    }
  }, 150);
}

function enterEditor(state, mode) {
  if (!state.filePath) return;
  if (mode !== 'reader' && !state.editSession) {
    const { EditSession } = require('./lib/edit-session');
    try {
      const active = editSessions.get(state.filePath) ?? new EditSession(state.filePath);
      editSessions.set(state.filePath, active);
      state.editSession = active;
    } catch {
      status(state, 'editorUnavailable');
      return;
    }
  }
  if (state.editSession) {
    state.editMode = mode;
    sendEditor(state, state.editSession, { mode });
  }
}

function saveEditor(state) {
  const session = state.editSession;
  if (!session) return false;
  try {
    session.save();
    refreshDraft(session);
    status(state, 'editorSaved');
    return true;
  } catch {
    session.refresh();
    publishDraft(session);
    status(state, session.conflict ? 'editorConflict' : 'editorSaveFailed');
    return false;
  }
}

async function saveEditorAs(state, session, revision) {
  if (state.saveAsPending) return 'stale';
  state.saveAsPending = true;
  try {
    const t = desktopLocale().t;
    const filename = path.basename(session.file, path.extname(session.file));
    const result = await dialog.showSaveDialog(state.window, {
      title: t('editorSaveAs'), defaultPath: path.join(path.dirname(session.file), filename + '-copy.md'),
      filters: [{ name: t('markdownFiles'), extensions: ['md', 'markdown'] }],
    });
    if (result.canceled || !result.filePath || state.window.isDestroyed()) return 'cancelled';
    if (state.editSession !== session || revision !== session.revision) {
      return 'stale';
    }
    const saved = session.saveAs(result.filePath, (file) =>
      [...windows.values()].some((entry) => entry.filePath === file));
    if (!renderFile(state, saved, { newRoot: true, expectedCanonical: saved })) return 'failed';
    status(state, 'editorSaved');
    return 'saved';
  } catch (error) {
    return error.code === 'EEXIST' ? 'exists' : 'failed';
  } finally {
    state.saveAsPending = false;
  }
}

function flushEditor(state) {
  const token = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(false), 4000);
    function finish(ok) {
      clearTimeout(timer);
      state.editorFlush = null;
      resolve(ok);
    }
    state.editorFlush = { token, finish };
    send(state, { type: 'editorFlush', token });
  });
}

async function leaveDocument(state, action) {
  if (state.leaving || state.saveAsPending || state.window.isDestroyed()) return false;
  const session = state.editSession;
  if (!session) return action();
  state.leaving = true;
  try {
    if (!await flushEditor(state)) {
      status(state, 'editorPending');
      return false;
    }
    if (state.window.isDestroyed() || state.editSession !== session) return false;
    if (session.dirty) {
      const t = desktopLocale().t;
      const revision = session.revision;
      const { response } = await dialog.showMessageBox(state.window, {
        type: 'warning', message: t('editorUnsaved'), detail: path.basename(session.file),
        buttons: [t('editorSave'), t('editorDiscard'), t('editorCancel')], defaultId: 0, cancelId: 2, noLink: true,
      });
      if (state.window.isDestroyed() || state.editSession !== session || session.revision !== revision || response === 2) return false;
      if (response === 0 && !saveEditor(state)) return false;
    }
    return action();
  } finally {
    state.leaving = false;
    send(state, { type: 'editorUnfreeze' });
  }
}

async function openDocument(state, candidate, options) {
  const canonical = validateLocalMarkdownFile(candidate);
  if (!canonical) { status(state, 'openInvalid'); return false; }
  const approved = { ...options, expectedCanonical: canonical };
  if (canonical === state.filePath) return renderFile(state, canonical, approved);
  return leaveDocument(state, () => renderFile(state, canonical, approved));
}

function sendSettingsUpdate(state) {
  const settings = settingsFor(state.filePath);
  if (state.filePath && state.lastSettings?.ui.locale !== settings.ui.locale) {
    refreshDocument(state);
    return;
  }
  state.lastSettings = settings;
  if (!state.filePath) {
    send(state, { type: 'empty', systemTheme: systemTheme(), ...settings });
    return;
  }
  if (state.lastRendered) {
    send(state, { type: 'settings', systemTheme: systemTheme(), ...settings });
  }
}

async function openFileDialog(state) {
  if (!state || state.window.isDestroyed()) return;
  try {
    const result = await dialog.showOpenDialog(state.window, {
      title: desktopLocale().t('openFile'),
      properties: ['openFile'],
      filters: [{ name: desktopLocale().t('markdownFiles'), extensions: ['md', 'markdown'] }],
    });
    if (state.window.isDestroyed() || result.canceled || !result.filePaths.length) return;
    await openDocument(state, result.filePaths[0], { newRoot: true });
  } catch {
    status(state, 'pickerFailed');
  }
}

function openExternalEditor(state) {
  if (!state || !state.filePath) return;
  const canonical = validateLocalMarkdownFile(state.filePath);
  if (!canonical) return;
  const notepad = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'notepad.exe');
  try {
    const child = spawn(notepad, [canonical], {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: false,
    });
    child.once('error', () => {
      status(state, 'notepadFailed');
    });
    child.once('spawn', () => {
      child.unref();
      status(state, 'notepadOpened');
    });
  } catch {
    status(state, 'notepadFailed');
  }
}

async function loadAndWaitForPrintReady(printWin, url, timeoutMs = PRINT_READY_TIMEOUT_MS) {
  let timer;
  let onClosed;
  let settled = false;
  const abort = new Promise((_resolve, reject) => {
    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Print readiness timed out'));
    }, timeoutMs);
    onClosed = () => {
      if (settled) return;
      settled = true;
      reject(new Error('Print window closed'));
    };
    printWin.once('closed', onClosed);
  });
  const run = (async () => {
    await printWin.loadURL(url);
    if (settled || printWin.isDestroyed()) throw new Error('Print window closed');
    await printWin.webContents.executeJavaScript(
      `new Promise((resolve) => {
        const check = () => {
          if (window.__mdReaderPrintReady) return resolve(true);
          setTimeout(check, 25);
        };
        check();
      })`
    );
  })();
  run.catch(() => {});
  abort.catch(() => {});
  try {
    await Promise.race([run, abort]);
  } finally {
    settled = true;
    clearTimeout(timer);
    if (onClosed && !printWin.isDestroyed()) {
      printWin.removeListener('closed', onClosed);
    }
  }
}

async function exportDocument(state, mode, message) {
  if (!state || state.window.isDestroyed()) return;
  if (state.exporting) {
    status(state, 'exportBusy');
    return;
  }
  if (!state.filePath || !state.lastRendered || !state.lastSettings || message.revision !== state.revision ||
      state.renderedEditRevision !== (editSessions.get(state.filePath)?.revision ?? 0)) {
    status(state, 'changed');
    return;
  }

  // Capture one immutable snapshot of the exact approved revision before any async boundary.
  const snapshot = {
    windowId: state.id,
    filePath: state.filePath,
    title: path.basename(state.filePath),
    html: state.lastRendered.html,
    dir: state.lastRendered.dir,
    settings: { ...state.lastSettings },
    revision: state.revision,
    imageTokens: new Map(state.imageTokens),
    diagrams: message.diagrams,
  };

  state.exporting = true;
  let printToken = null;
  let printWin = null;
  let ownerClosed = false;
  const onOwnerClosed = () => {
    ownerClosed = true;
    if (printWin && !printWin.isDestroyed()) printWin.destroy();
  };
  state.window.once('closed', onOwnerClosed);
  try {
    let pdfTarget = null;
    if (mode === 'pdf') {
      const base = path.basename(snapshot.filePath, path.extname(snapshot.filePath));
      const picked = await dialog.showSaveDialog(state.window, {
        title: desktopLocale().t('saveAsPdf'),
        defaultPath: path.join(path.dirname(snapshot.filePath), `${base}.pdf`),
        filters: [{ name: desktopLocale().t('saveAsPdf'), extensions: ['pdf'] }],
      });
      if (ownerClosed || state.window.isDestroyed() || picked.canceled || !picked.filePath) return;
      if (state.revision !== snapshot.revision || state.filePath !== snapshot.filePath) {
        status(state, 'changed');
        return;
      }
      pdfTarget = picked.filePath;
    }

    if (ownerClosed || state.window.isDestroyed()) return;
    printToken = crypto.randomBytes(12).toString('hex');
    const scopedHtml = scopePrintImageUrls(snapshot.html, snapshot.windowId, printToken, snapshot.imageTokens);
    const nonce = crypto.randomBytes(16).toString('base64url');
    const html = printPage({
      html: scopedHtml,
      dir: snapshot.dir,
      settings: snapshot.settings,
      title: snapshot.title,
      css: `${APP_ORIGIN}/media/viewer.css`,
      katexCss: `${APP_ORIGIN}/dist/katex/katex.min.css`,
      scriptNonce: nonce,
      diagrams: snapshot.diagrams,
      csp: desktopPrintCsp(nonce),
      autoPrint: false,
    });

    printSnapshots.set(printToken, {
      html,
      imageTokens: snapshot.imageTokens,
      served: false,
    });

    printWin = new BrowserWindow({
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
      },
    });
    printWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    printWin.webContents.on('will-navigate', (event) => event.preventDefault());
    if (ownerClosed || state.window.isDestroyed()) return;

    await loadAndWaitForPrintReady(printWin, `${APP_SCHEME}://print/${printToken}`, PRINT_READY_TIMEOUT_MS);
    if (ownerClosed || state.window.isDestroyed() || printWin.isDestroyed()) return;

    if (mode === 'pdf') {
      if (state.revision !== snapshot.revision || state.filePath !== snapshot.filePath) {
        status(state, 'changed');
        return;
      }
      const pdfBytes = await printWin.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
      });
      if (ownerClosed || state.window.isDestroyed()) return;
      if (state.revision !== snapshot.revision || state.filePath !== snapshot.filePath) {
        status(state, 'changed');
        return;
      }
      await fs.promises.writeFile(pdfTarget, pdfBytes);
      const ui = desktopLocale();
      const name = path.basename(pdfTarget);
      const label = ui.dir === 'rtl' ? '\u2068' + name + '\u2069' : name;
      send(state, { type: 'status', value: ui.t('pdfSaved').replace('{name}', () => label) });
    } else {
      await new Promise((resolve, reject) => {
        let settled = false;
        const onPrintClosed = () => finish(resolve);
        const finish = (fn, arg) => {
          if (settled) return;
          settled = true;
          if (printWin && !printWin.isDestroyed()) printWin.removeListener('closed', onPrintClosed);
          fn(arg);
        };
        printWin.once('closed', onPrintClosed);
        printWin.webContents.print({ silent: false, printBackground: true }, (success, failureReason) => {
          if (success) return finish(resolve);
          if (!failureReason || /^cancel/i.test(String(failureReason))) return finish(resolve);
          finish(reject, new Error(String(failureReason)));
        });
      });
    }
  } catch {
    if (!ownerClosed && !state.window.isDestroyed()) {
      status(state, mode === 'pdf' ? 'savePdfFailed' : 'printFailed');
    }
  } finally {
    if (!state.window.isDestroyed()) state.window.removeListener('closed', onOwnerClosed);
    if (printToken) printSnapshots.delete(printToken);
    if (printWin && !printWin.isDestroyed()) printWin.destroy();
    state.exporting = false;
  }
}

async function handleLink(state, href) {
  if (!state.allowedLinks.has(href)) return;
  const kind = classifyLink(href);
  if (kind === 'external') {
    try {
      await electronShell.openExternal(href);
    } catch {
      status(state, 'externalFailed');
    }
    return;
  }
  if (kind !== 'relative' || !state.resolve) return;
  const target = state.resolve(href);
  if (!target) {
    status(state, 'linkedMissing');
    return;
  }
  if (MARKDOWN_FILE.test(target)) {
    const { fragment } = splitLink(href);
    await openDocument(state, target, { anchor: fragment || undefined });
  } else {
    status(state, 'markdownOnly');
  }
}

function publishFiles(state, refresh = false) {
  const fileContext = state.files?.context() ?? { sessionId: null, generation: 0, fileNavigationOpen: false };
  send(state, { type: 'filesContext', fileContext, refresh });
}

async function handleFileTree(state, message) {
  const files = state.files;
  const { action, mode, id, request } = message;
  if (!files) {
    send(state, { type: 'fileTree', request, sessionId: null, generation: 0 });
    return;
  }
  if (action === 'list' && message.sessionId === undefined) {
    files.visible = true;
    publishFiles(state);
    return;
  }
  if (!files.matches(message)) {
    publishFiles(state, true);
    return;
  }
  if (action === 'hide') { files.visible = false; return; }
  files.visible = true;
  const entry = action === 'open' ? files.open(mode, id) :
    action === 'back' || action === 'forward' ? files.step(action === 'back' ? -1 : 1) : undefined;
  if (entry) await openDocument(state, entry.file, { anchor: entry.fragment, historyIndex: entry.index });
  if (!files.matches(message)) return;
  const tree = await files.list(mode, action, id);
  if (files === state.files && files.matches(message)) send(state, { type: 'fileTree', request, ...tree });
}

async function chooseTreeFolder(state, message) {
  const files = state.files;
  if (!files?.matches(message)) return;
  const result = await dialog.showOpenDialog(state.window, {
    title: desktopLocale().t('openFolder'),
    properties: ['openDirectory'],
  });
  if (state.window.isDestroyed() || state.files !== files || !files.matches(message)) return;
  if (!result.canceled && result.filePaths.length && files.choose(result.filePaths[0])) publishFiles(state);
}

function stateForSender(webContents) {
  const win = BrowserWindow.fromWebContents(webContents);
  if (!win) return null;
  for (const state of windows.values()) {
    if (state.window === win) return state;
  }
  return null;
}

function registerIpc() {
  ipcMain.on('md-reader:message', async (event, message) => {
    if (!isTrustedSender(event) || !validDesktopMessage(message)) return;
    const state = stateForSender(event.sender);
    if (!state) return;

    try {
      switch (message.type) {
        case 'ready':
          state.ready = true;
          if (state.pendingFile) {
            const initial = state.pendingFile;
            state.pendingFile = null;
            renderFile(state, initial);
          } else if (state.filePath) {
            refreshDocument(state);
            if (state.editSession) sendEditor(state, state.editSession);
          } else {
            sendSettingsUpdate(state);
          }
          if (activeUpdateNotification) {
            send(state, { type: 'updateAvailable', ...activeUpdateNotification });
          }
          break;
        case 'openFile':
          await openFileDialog(state);
          break;
        case 'setPreferences':
          safeSavePreference(state, () => configStore.setPreferences(message.value));
          if (Object.hasOwn(message.value, 'language')) buildMenu();
          for (const entry of windows.values()) sendSettingsUpdate(entry);
          break;
        case 'fileTree':
          await handleFileTree(state, message);
          break;
        case 'chooseTreeFolder':
          await chooseTreeFolder(state, message);
          break;
        case 'setMode':
          if (state.filePath) {
            safeSavePreference(state, () => configStore.setMode(state.filePath, message.value));
            refreshDocument(state);
          }
          break;
        case 'setFontSize':
          safeSavePreference(state, () => configStore.setFontSize(message.value));
          for (const entry of windows.values()) sendSettingsUpdate(entry);
          break;
        case 'setAppearance':
          safeSavePreference(state, () => configStore.setAppearance(message.value));
          for (const entry of windows.values()) sendSettingsUpdate(entry);
          break;
        case 'link':
          await handleLink(state, message.href);
          break;
        case 'editSource':
          enterEditor(state, 'raw');
          break;
        case 'editorMode':
          if (message.value === 'reader' && state.editSession?.conflict) status(state, 'editorConflict');
          else if (!state.leaving && !state.saveAsPending) enterEditor(state, message.value);
          break;
        case 'editorEdit': {
          const session = state.editSession;
          if (!session || message.session !== session.id || state.leaving && !state.editorFlush) break;
          const accepted = session.edit(message.revision, message.change);
          state.lastEditorAck = { session: session.id, request: message.request, accepted };
          sendEditor(state, session, state.lastEditorAck);
          if (accepted) refreshDraft(session);
          break;
        }
        case 'editorSave':
        case 'editorSaveAs': {
          const session = state.editSession;
          let result = 'stale';
          if (!state.leaving && !state.saveAsPending && session?.id === message.session) {
            if (message.revision !== session.revision) sendEditor(state, session);
            else if (message.type === 'editorSave') result = saveEditor(state) ? 'saved' : 'failed';
            else {
              state.activeSaveRequest = message.request;
              try {
                result = await saveEditorAs(state, session, message.revision);
              } finally {
                if (state.activeSaveRequest === message.request) state.activeSaveRequest = null;
              }
            }
          }
          state.lastSaveResult = { type: 'editorSaveResult', session: message.session, request: message.request, result };
          send(state, state.lastSaveResult);
          break;
        }
        case 'editorSync': {
          const session = state.editSession;
          if (!session || session.id !== message.session) {
            if (message.saveRequest && state.lastSaveResult?.session === message.session &&
                state.lastSaveResult.request === message.saveRequest) {
              send(state, state.lastSaveResult);
            } else {
              send(state, { type: 'editorSyncStatus', session: message.session, state: 'stale' });
            }
            break;
          }
          if (message.editRequest) {
            const previous = state.lastEditorAck;
            const accepted = previous?.session === session.id && previous.request === message.editRequest && previous.accepted;
            sendEditor(state, session, { request: message.editRequest, accepted });
          }
          if (message.saveRequest) {
            if (state.saveAsPending && state.activeSaveRequest === message.saveRequest) {
              send(state, { type: 'editorSyncStatus', session: session.id, saveRequest: message.saveRequest, state: 'pending' });
            } else {
              const previous = state.lastSaveResult;
              const result = previous?.session === session.id && previous.request === message.saveRequest ? previous.result : 'stale';
              send(state, { type: 'editorSaveResult', session: session.id, request: message.saveRequest, result });
            }
          }
          break;
        }
        case 'editorFlushed':
          if (state.editorFlush?.token === message.token) state.editorFlush.finish(message.ok);
          break;
        case 'editorCopyDraft': {
          let ok = false;
          if (state.editSession && message.session === state.editSession.id) {
            try {
              clipboard.writeText(message.value);
              ok = true;
            } catch {
              ok = false;
            }
          }
          send(state, { type: 'editorCopyResult', session: message.session, request: message.request, ok });
          break;
        }
        case 'copyCode':
          clipboard.writeText(message.value);
          status(state, 'codeCopied');
          break;
        case 'copied':
          status(state, 'copied');
          break;
        case 'print':
          await exportDocument(state, 'print', message);
          break;
        case 'savePdf':
          await exportDocument(state, 'pdf', message);
          break;
        case 'updateAction':
          await handleUpdateAction(state, message);
          break;
      }
    } catch {
      if (message.type === 'fileTree') publishFiles(state, true);
      status(state, 'actionFailed');
    }
  });

  ipcMain.on('md-reader:open-dropped', async (event, filePath) => {
    if (!isTrustedSender(event)) return;
    const state = stateForSender(event.sender);
    if (!state) return;
    try {
      await openDocument(state, filePath, { newRoot: true });
    } catch {
      status(state, 'openInvalid');
    }
  });
}

function redoAccelerator(platform = process.platform) {
  return platform === 'darwin' ? 'Cmd+Shift+Z' : 'Ctrl+Y';
}

function buildMenu() {
  const { t } = desktopLocale();
  const activeState = () => {
    const focused = BrowserWindow.getFocusedWindow();
    if (!focused) return null;
    for (const entry of windows.values()) if (entry.window === focused) return entry;
    return null;
  };
  const applyAll = (updateFn) => {
    const st = activeState();
    safeSavePreference(st, updateFn);
    for (const entry of windows.values()) sendSettingsUpdate(entry);
  };
  const template = [
    {
      label: t('file'),
      submenu: [
        {
          label: t('openFile'),
          accelerator: 'CmdOrCtrl+O',
          click: () => { const st = activeState(); if (st) openFileDialog(st).catch(() => {}); },
        },
        {
          label: t('newWindow'),
          accelerator: 'CmdOrCtrl+N',
          click: () => createWindow(null),
        },
        { type: 'separator' },
        {
          label: t('editorSave'),
          accelerator: 'CmdOrCtrl+S',
          click: () => { const st = activeState(); if (st?.editSession) send(st, { type: 'editorIntent', action: 'editorSave' }); },
        },
        {
          label: t('editorSaveAs'),
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => { const st = activeState(); if (st?.editSession) send(st, { type: 'editorIntent', action: 'editorSaveAs' }); },
        },
        ...(process.platform === 'win32' ? [{
          label: t('editNotepad'),
          click: () => { const st = activeState(); if (st) openExternalEditor(st); },
        }] : []),
        {
          label: t('reveal'),
          click: () => {
            const st = activeState();
            if (st?.filePath) {
              try { electronShell.showItemInFolder(st.filePath); } catch {}
            }
          },
        },
        { type: 'separator' },
        {
          label: t('print'),
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            const st = activeState();
            if (st?.filePath) st.window.webContents.executeJavaScript('document.getElementById("print")?.click()').catch(() => {});
          },
        },
        {
          label: t('saveAsPdf'),
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => {
            const st = activeState();
            if (st?.filePath) st.window.webContents.executeJavaScript('document.getElementById("save-pdf")?.click()').catch(() => {});
          },
        },
        { type: 'separator' },
        { role: 'quit', label: t('exit') },
      ],
    },
    {
      label: t('editMenu'),
      submenu: [
        {
          label: t('editorUndo'),
          accelerator: 'CmdOrCtrl+Z',
          click: (_item, win) => {
            const st = activeState();
            if (st?.editSession && st.editMode === 'visual') send(st, { type: 'editorIntent', action: 'editorUndo' });
            else win?.webContents.undo();
          },
        },
        {
          label: t('editorRedo'),
          accelerator: redoAccelerator(),
          click: (_item, win) => {
            const st = activeState();
            if (st?.editSession && st.editMode === 'visual') send(st, { type: 'editorIntent', action: 'editorRedo' });
            else win?.webContents.redo();
          },
        },
        { role: 'cut' },
        { role: 'copy', label: t('copy') },
        { role: 'paste' },
        { role: 'selectAll', label: t('selectAll') },
      ],
    },
    {
      label: t('view'),
      submenu: [
        {
          label: t('settings'),
          click: () => activeState()?.window.webContents.send('md-reader:message', { type: 'showSettings' }),
        },
        { type: 'separator' },
        {
          label: t('larger'),
          accelerator: 'CmdOrCtrl+=',
          click: () => applyAll(() => configStore.setFontSize(configStore.data.fontSize + 1)),
        },
        {
          label: t('smaller'),
          accelerator: 'CmdOrCtrl+-',
          click: () => applyAll(() => configStore.setFontSize(configStore.data.fontSize - 1)),
        },
        {
          label: t('resetSize'),
          accelerator: 'CmdOrCtrl+0',
          click: () => applyAll(() => configStore.setFontSize(FONT_SIZE)),
        },
        { type: 'separator' },
        {
          label: t('appearance'),
          submenu: ['auto', 'light', 'dark'].map((value) => ({
            label: t(value === 'auto' ? 'systemTheme' : value),
            click: () => applyAll(() => configStore.setAppearance(value)),
          })),
        },
      ],
    },
    {
      label: t('help'),
      submenu: [
        {
          label: t('checkForUpdatesMenu'),
          click: () => { void runDesktopUpdateCheck({ manual: true }).catch(() => {}); },
        },
        { type: 'separator' },
        {
          label: t('about'),
          click: () => {
            const focused = BrowserWindow.getFocusedWindow();
            dialog.showMessageBox(focused || undefined, {
              type: 'info',
              title: t('about'),
              message: `Md Reader RTL ${app.getVersion()}`,
              detail: t('aboutDetail'),
            }).catch(() => {});
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(initialFile) {
  const id = nextWindowId++;
  const window = new BrowserWindow({
    width: 1120,
    height: 820,
    minWidth: 420,
    minHeight: 360,
    title: 'Md Reader RTL',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#202329' : '#fcfcfd',
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
    },
  });

  const state = {
    id,
    window,
    ready: false,
    exporting: false,
    filePath: null,
    pendingFile: initialFile || null,
    resolve: null,
    imageTokens: new Map(),
    allowedLinks: new Set(),
    revision: 0,
    lastRendered: null,
    lastSettings: null,
    watcher: null,
    watchTimer: null,
  };
  windows.set(id, state);

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.on('focus', () => {
    const editSession = editSessions.get(state.filePath);
    if (editSession?.refresh()) refreshDraft(editSession);
    else if (editSession) publishDraft(editSession);
  });
  window.on('close', (event) => {
    if (!state.editSession || state.closeApproved) return;
    event.preventDefault();
    leaveDocument(state, () => {
      state.closeApproved = true;
      window.close();
      return true;
    }).catch(() => status(state, 'editorPending'));
  });
  window.on('closed', () => {
    state.editorFlush?.finish(false);
    stopWatcher(state);
    state.files?.dispose();
    windows.delete(id);
    detachEditor(state);
  });

  window.loadURL(APP_INDEX_URL);
  return state;
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const filePath = extractCliMarkdownPath(argv, app.isPackaged);
    const existing = [...windows.values()][0];
    if (filePath) {
      if (existing && !existing.filePath) {
        if (existing.ready) renderFile(existing, filePath, { newRoot: true });
        else existing.pendingFile = filePath;
        if (existing.window.isMinimized()) existing.window.restore();
        existing.window.focus();
      } else {
        createWindow(filePath);
      }
    } else if (existing) {
      if (existing.window.isMinimized()) existing.window.restore();
      existing.window.focus();
    } else {
      createWindow(null);
    }
  });

  app.whenReady().then(() => {
    configStore = new DesktopConfigStore(app.getPath('userData'));
    registerProtocol();
    hardenSession();
    registerIpc();
    buildMenu();

    nativeTheme.on('updated', () => {
      for (const entry of windows.values()) sendSettingsUpdate(entry);
    });

    const initialFile = extractCliMarkdownPath(process.argv, app.isPackaged);
    createWindow(initialFile);
    // Run at most one non-blocking startup update check per process launch after creating the window.
    void runDesktopUpdateCheck({ manual: false }).catch(() => {});
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
