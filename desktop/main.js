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
const { FONT_SIZE } = require('../src/settings');
const { shell: renderShellHtml } = require('../src/shell');
const { printPage } = require('../src/print');
const { isDiagramImage } = require('../src/diagram-policy');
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
const printSnapshots = new Map();
let configStore;
let nextWindowId = 1;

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
          nonce,
          csp: desktopCsp(nonce),
          host: 'desktop',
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
      title: 'Save Mermaid SVG',
      defaultPath: fileName,
      filters: [{ name: 'SVG Image', extensions: ['svg'] }],
    });
    if (win) {
      item.once('done', (_e, downloadState) => {
        if (downloadState === 'completed' && !win.isDestroyed()) {
          win.webContents.send('md-reader:message', { type: 'status', value: 'Saved SVG diagram.' });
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
    send(state, { type: 'status', value: 'Applied setting for this session, but could not save preferences to disk.' });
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
    state.watcher = fs.watch(filePath, () => {
      clearTimeout(state.watchTimer);
      state.watchTimer = setTimeout(() => {
        if (state.filePath === filePath && !state.window.isDestroyed()) {
          renderFile(state, filePath, { preserveAnchor: true });
        }
      }, WATCH_DEBOUNCE_MS);
    });
    state.watcher.on('error', () => stopWatcher(state));
  } catch {
    state.watcher = null;
  }
}

function renderFile(state, filePath, options = {}) {
  const canonical = validateLocalMarkdownFile(filePath);
  if (!canonical) {
    send(state, { type: 'status', value: 'Could not open this file. Select a local .md or .markdown file.' });
    return false;
  }
  let text;
  try {
    text = fs.readFileSync(canonical, 'utf8');
  } catch {
    send(state, { type: 'status', value: 'Could not read the selected Markdown file.' });
    return false;
  }

  const directory = path.dirname(canonical);
  const resolve = localPaths(directory);
  const settings = configStore.settingsFor(canonical);
  const imageTokens = new Map();
  const resolvedImages = new Map();
  const { render } = loadRenderer();

  const rendered = render(text, {
    mode: settings.mode,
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

  state.filePath = canonical;
  state.resolve = resolve;
  state.imageTokens = imageTokens;
  state.allowedLinks = new Set(rendered.links || []);
  state.revision += 1;
  state.lastRendered = rendered;
  state.lastSettings = settings;
  if (!state.window.isDestroyed()) {
    state.window.setTitle(`${path.basename(canonical)} — Md Reader RTL`);
  }

  if (!options.preserveAnchor) watchDocument(state, canonical);

  send(state, {
    type: 'render',
    html: rendered.html,
    dir: rendered.dir,
    headings: rendered.headings,
    revision: state.revision,
    anchor: options.anchor,
    systemTheme: systemTheme(),
    ...settings,
  });
  return true;
}

function sendSettingsUpdate(state) {
  const settings = configStore.settingsFor(state.filePath);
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
      title: 'Open Markdown File',
      properties: ['openFile'],
      filters: [{ name: 'Markdown Files', extensions: ['md', 'markdown'] }],
    });
    if (state.window.isDestroyed() || result.canceled || !result.filePaths.length) return;
    renderFile(state, result.filePaths[0]);
  } catch {
    send(state, { type: 'status', value: 'Could not open file picker.' });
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
      send(state, { type: 'status', value: 'Could not open Notepad for this file.' });
    });
    child.once('spawn', () => {
      child.unref();
      send(state, { type: 'status', value: 'Opened source in Notepad.' });
    });
  } catch {
    send(state, { type: 'status', value: 'Could not open Notepad for this file.' });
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
    send(state, { type: 'status', value: 'A print or PDF export is already in progress.' });
    return;
  }
  if (!state.filePath || !state.lastRendered || !state.lastSettings || message.revision !== state.revision) {
    send(state, { type: 'status', value: 'Document changed, try again.' });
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
        title: 'Save as PDF',
        defaultPath: path.join(path.dirname(snapshot.filePath), `${base}.pdf`),
        filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
      });
      if (ownerClosed || state.window.isDestroyed() || picked.canceled || !picked.filePath) return;
      if (state.revision !== snapshot.revision || state.filePath !== snapshot.filePath) {
        send(state, { type: 'status', value: 'Document changed, try again.' });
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
        send(state, { type: 'status', value: 'Document changed, try again.' });
        return;
      }
      const pdfBytes = await printWin.webContents.printToPDF({
        printBackground: true,
        pageSize: 'A4',
      });
      if (ownerClosed || state.window.isDestroyed()) return;
      if (state.revision !== snapshot.revision || state.filePath !== snapshot.filePath) {
        send(state, { type: 'status', value: 'Document changed, try again.' });
        return;
      }
      await fs.promises.writeFile(pdfTarget, pdfBytes);
      send(state, { type: 'status', value: `Saved PDF to ${path.basename(pdfTarget)}.` });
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
      send(state, { type: 'status', value: mode === 'pdf' ? 'Could not save PDF.' : 'Could not print document.' });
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
      send(state, { type: 'status', value: 'Could not open external link.' });
    }
    return;
  }
  if (kind !== 'relative' || !state.resolve) return;
  const target = state.resolve(href);
  if (!target) {
    send(state, { type: 'status', value: 'Linked file is unavailable inside this document folder.' });
    return;
  }
  if (MARKDOWN_FILE.test(target)) {
    const { fragment } = splitLink(href);
    renderFile(state, target, { anchor: fragment || undefined });
  } else {
    send(state, { type: 'status', value: 'Only local Markdown files can be opened from relative links.' });
  }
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
            renderFile(state, state.filePath);
          } else {
            sendSettingsUpdate(state);
          }
          break;
        case 'openFile':
          await openFileDialog(state);
          break;
        case 'setMode':
          if (state.filePath) {
            safeSavePreference(state, () => configStore.setMode(state.filePath, message.value));
            renderFile(state, state.filePath, { preserveAnchor: true });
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
          openExternalEditor(state);
          break;
        case 'copyCode':
          clipboard.writeText(message.value);
          send(state, { type: 'status', value: 'Code copied.' });
          break;
        case 'copied':
          send(state, { type: 'status', value: 'Copied with formatting.' });
          break;
        case 'print':
          await exportDocument(state, 'print', message);
          break;
        case 'savePdf':
          await exportDocument(state, 'pdf', message);
          break;
      }
    } catch {
      send(state, { type: 'status', value: 'Could not complete this action.' });
    }
  });

  ipcMain.on('md-reader:open-dropped', (event, filePath) => {
    if (!isTrustedSender(event)) return;
    const state = stateForSender(event.sender);
    if (!state) return;
    try {
      renderFile(state, filePath);
    } catch {
      send(state, { type: 'status', value: 'Could not open dropped file.' });
    }
  });
}

function buildMenu() {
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
      label: '&File',
      submenu: [
        {
          label: '&Open Markdown File…',
          accelerator: 'CmdOrCtrl+O',
          click: () => { const st = activeState(); if (st) openFileDialog(st).catch(() => {}); },
        },
        {
          label: '&New Window',
          accelerator: 'CmdOrCtrl+N',
          click: () => createWindow(null),
        },
        { type: 'separator' },
        {
          label: '&Edit Source in Notepad',
          click: () => { const st = activeState(); if (st) openExternalEditor(st); },
        },
        {
          label: '&Reveal in File Explorer',
          click: () => {
            const st = activeState();
            if (st?.filePath) {
              try { electronShell.showItemInFolder(st.filePath); } catch {}
            }
          },
        },
        { type: 'separator' },
        {
          label: '&Print…',
          accelerator: 'CmdOrCtrl+P',
          click: () => {
            const st = activeState();
            if (st?.filePath) st.window.webContents.executeJavaScript('document.getElementById("print")?.click()').catch(() => {});
          },
        },
        {
          label: 'Save as &PDF…',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => {
            const st = activeState();
            if (st?.filePath) st.window.webContents.executeJavaScript('document.getElementById("save-pdf")?.click()').catch(() => {});
          },
        },
        { type: 'separator' },
        { role: 'quit', label: 'E&xit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        { role: 'copy' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '&View',
      submenu: [
        {
          label: 'Larger Text',
          accelerator: 'CmdOrCtrl+=',
          click: () => applyAll(() => configStore.setFontSize(configStore.data.fontSize + 1)),
        },
        {
          label: 'Smaller Text',
          accelerator: 'CmdOrCtrl+-',
          click: () => applyAll(() => configStore.setFontSize(configStore.data.fontSize - 1)),
        },
        {
          label: 'Reset Text Size',
          accelerator: 'CmdOrCtrl+0',
          click: () => applyAll(() => configStore.setFontSize(FONT_SIZE)),
        },
        { type: 'separator' },
        {
          label: 'Appearance',
          submenu: ['auto', 'light', 'dark'].map((value) => ({
            label: value === 'auto' ? 'System theme' : value[0].toUpperCase() + value.slice(1),
            click: () => applyAll(() => configStore.setAppearance(value)),
          })),
        },
      ],
    },
    {
      label: '&Help',
      submenu: [
        {
          label: 'About Md Reader RTL',
          click: () => {
            const focused = BrowserWindow.getFocusedWindow();
            dialog.showMessageBox(focused || undefined, {
              type: 'info',
              title: 'About Md Reader RTL',
              message: `Md Reader RTL ${app.getVersion()}`,
              detail: 'Offline Markdown reader for Persian, Arabic, and mixed RTL/LTR technical documents.\n\nMIT License. Independent derivative of HiTLandco/hit-mdviewer. Includes Vazirmatn (SIL OFL 1.1).',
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
  window.on('closed', () => {
    stopWatcher(state);
    windows.delete(id);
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
        if (existing.ready) renderFile(existing, filePath);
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
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
