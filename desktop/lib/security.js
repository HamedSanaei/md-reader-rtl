'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { validFileContext, validMessage } = require('../../src/policy');
const { contained } = require('../../src/resources');

const APP_SCHEME = 'mdreader';
const APP_ORIGIN = `${APP_SCHEME}://app`;
const APP_INDEX_URL = `${APP_ORIGIN}/index.html`;
const MARKDOWN_FILE = /\.(?:md|markdown)$/i;
const MAX_PATH_LENGTH = 4096;
const MAX_RASTER_BYTES = 25 * 1024 * 1024;

const STATIC_ASSETS = new Map([
  ['/media/viewer.css', 'text/css; charset=utf-8'],
  ['/media/viewer.js', 'text/javascript; charset=utf-8'],
  ['/media/navigation.js', 'text/javascript; charset=utf-8'],
  ['/media/fonts/Dastkhat-Variable.woff2', 'font/woff2'],
  ['/media/fonts/Vazirmatn-Variable.woff2', 'font/woff2'],
  ['/dist/diagrams.js', 'text/javascript; charset=utf-8'],
  ['/dist/editor.js', 'text/javascript; charset=utf-8'],
  ['/dist/katex/katex.min.css', 'text/css; charset=utf-8'],
]);

const RASTER_MIMES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.avif', 'image/avif'],
  ['.bmp', 'image/bmp'],
  ['.ico', 'image/x-icon'],
]);

function isUncPath(filePath) {
  return /^\\\\|^\/\/|^\\\\\?\\UNC\\/i.test(filePath);
}

function validateLocalMarkdownFile(candidatePath) {
  if (typeof candidatePath !== 'string') return null;
  const trimmed = candidatePath.trim();
  if (!trimmed || trimmed.length > MAX_PATH_LENGTH || /[\u0000-\u001f]/.test(trimmed)) return null;
  if (isUncPath(trimmed)) return null;
  try {
    const resolved = path.resolve(trimmed);
    if (isUncPath(resolved)) return null;
    const canonical = fs.realpathSync(resolved);
    if (isUncPath(canonical)) return null;
    if (!MARKDOWN_FILE.test(canonical)) return null;
    if (!fs.statSync(canonical).isFile()) return null;
    return canonical;
  } catch {
    return null;
  }
}

function extractCliMarkdownPath(argv, isPackaged) {
  if (!Array.isArray(argv)) return null;
  const start = isPackaged ? 1 : 2;
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== 'string' || !arg || arg.startsWith('-')) continue;
    const valid = validateLocalMarkdownFile(arg);
    if (valid) return valid;
  }
  return null;
}

function isTrustedSender(event) {
  const frame = event?.senderFrame;
  if (!frame || !event.sender || frame !== event.sender.mainFrame) return false;
  return frame.url === APP_INDEX_URL;
}

function validDesktopMessage(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return false;
  if (message.type === 'openFile') return true;
  if (message.type === 'chooseTreeFolder') return validFileContext(message);
  if (message.type === 'editorSaveAs') return require('../../src/editing').validEditorMessage({ ...message, type: 'editorSave' });
  if (message.type === 'editorFlushed') {
    return typeof message.token === 'string' && /^[a-f0-9-]{36}$/.test(message.token) && typeof message.ok === 'boolean';
  }
  if (message.type === 'savePdf') {
    return Number.isSafeInteger(message.revision) && Array.isArray(message.diagrams) && message.diagrams.length <= 500;
  }
  if (message.type === 'updateAction') {
    return ['open', 'notes', 'later', 'dismiss', 'disable'].includes(message.action) &&
      (message.version === undefined || (typeof message.version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(message.version)));
  }
  return validMessage(message);
}

function resolveStaticAppAsset(pathname, assetsRoot) {
  if (typeof pathname !== 'string' || !pathname.startsWith('/') || pathname.includes('\0') || pathname.includes('\\')) {
    return null;
  }
  let mime = STATIC_ASSETS.get(pathname);
  if (!mime && /^\/dist\/chunks\/[A-Za-z0-9._-]+\.js$/.test(pathname)) {
    mime = 'text/javascript; charset=utf-8';
  } else if (!mime && /^\/dist\/katex\/fonts\/[A-Za-z0-9._-]+\.woff2$/.test(pathname)) {
    mime = 'font/woff2';
  }
  if (!mime) return null;
  try {
    const realRoot = fs.realpathSync(assetsRoot);
    const resolved = path.resolve(realRoot, pathname.slice(1));
    if (!contained(realRoot, resolved)) return null;
    const canonical = fs.realpathSync(resolved);
    if (!contained(realRoot, canonical) || !fs.statSync(canonical).isFile()) return null;
    return { filePath: canonical, mime };
  } catch {
    return null;
  }
}

function mimeForRaster(filePath) {
  return RASTER_MIMES.get(path.extname(String(filePath || '')).toLowerCase()) || null;
}

function revalidateLocalRaster(entry) {
  if (!entry || typeof entry.href !== 'string' || typeof entry.resolve !== 'function' ||
      typeof entry.expectedCanonical !== 'string') {
    return null;
  }
  const canonical = entry.resolve(entry.href, true);
  if (!canonical || canonical !== entry.expectedCanonical || isUncPath(canonical)) return null;
  const mime = mimeForRaster(canonical);
  if (!mime) return null;
  try {
    const stat = fs.statSync(canonical);
    if (!stat.isFile() || stat.size > MAX_RASTER_BYTES) return null;
    return { filePath: canonical, mime, size: stat.size };
  } catch {
    return null;
  }
}

function isAllowedNetworkRequest(url) {
  return typeof url === 'string' && (/^mdreader:\/\//i.test(url) || /^data:/i.test(url));
}

function scopePrintImageUrls(html, windowId, printToken, imageTokens) {
  if (typeof html !== 'string' || !imageTokens || imageTokens.size === 0) return html;
  const prefix = `${APP_SCHEME}://doc/${windowId}/`;
  const replacementPrefix = `${APP_SCHEME}://print-doc/${printToken}/`;
  return html.replace(/<img\b((?:\s+[a-zA-Z_:][\w:.-]*="[^"]*")*)(\s*\/?>)/g, (tag, attrs, close) => {
    let isDocImg = false;
    attrs.replace(/\s+([a-zA-Z_:][\w:.-]*)="([^"]*)"/g, (_match, name, val) => {
      if (name === 'class' && val === 'document-image') isDocImg = true;
    });
    if (!isDocImg) return tag;
    const rewritten = attrs.replace(/(\s+)([a-zA-Z_:][\w:.-]*)="([^"]*)"/g, (match, ws, name, val) => {
      if (name !== 'src' || !val.startsWith(prefix)) return match;
      const token = val.slice(prefix.length);
      if (!/^[a-f0-9]{24}$/.test(token) || !imageTokens.has(token)) return match;
      return `${ws}src="${replacementPrefix}${token}"`;
    });
    return `<img${rewritten}${close}`;
  });
}

function desktopCsp(nonce) {
  return [
    "default-src 'none'",
    `img-src ${APP_SCHEME}://doc data:`,
    `font-src ${APP_SCHEME}://app data:`,
    `style-src ${APP_SCHEME}://app 'unsafe-inline'`,
    `script-src 'nonce-${nonce}' 'strict-dynamic'`,
    "connect-src 'none'",
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

function desktopPrintCsp(nonce) {
  return [
    "default-src 'none'",
    `img-src ${APP_SCHEME}://print-doc data:`,
    `font-src ${APP_SCHEME}://app data:`,
    `style-src ${APP_SCHEME}://app 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    "connect-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

function storeVersionFromSemver(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(String(version || ''));
  if (!match) throw new Error(`Invalid semantic version for Store mapping: ${version}`);
  const major = Number(match[1]) + 1;
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major > 65535 || minor > 65535 || patch > 65535) {
    throw new Error(`Version component out of MSIX range: ${version}`);
  }
  return `${major}.${minor}.${patch}.0`;
}

module.exports = {
  APP_INDEX_URL,
  APP_ORIGIN,
  APP_SCHEME,
  MARKDOWN_FILE,
  MAX_RASTER_BYTES,
  desktopCsp,
  desktopPrintCsp,
  extractCliMarkdownPath,
  isAllowedNetworkRequest,
  isTrustedSender,
  isUncPath,
  mimeForRaster,
  resolveStaticAppAsset,
  revalidateLocalRaster,
  scopePrintImageUrls,
  storeVersionFromSemver,
  validDesktopMessage,
  validateLocalMarkdownFile,
};
