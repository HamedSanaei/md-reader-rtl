'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { DesktopConfigStore, sanitizeStored } = require('../lib/config');
const {
  APP_INDEX_URL,
  desktopCsp,
  desktopPrintCsp,
  extractCliMarkdownPath,
  isAllowedNetworkRequest,
  isTrustedSender,
  isUncPath,
  mimeForRaster,
  resolveStaticAppAsset,
  storeVersionFromSemver,
  validDesktopMessage,
  validateLocalMarkdownFile,
} = require('../lib/security');
const { shell } = require('../../src/shell');

test('desktop security validates IPC senders, messages, network requests, and CSP', () => {
  const mainFrame = { url: APP_INDEX_URL };
  const subFrame = { url: APP_INDEX_URL };
  assert.equal(isTrustedSender({ sender: { mainFrame }, senderFrame: mainFrame }), true);
  assert.equal(isTrustedSender({ sender: { mainFrame }, senderFrame: subFrame }), false);
  assert.equal(isTrustedSender({ sender: { mainFrame }, senderFrame: { url: 'https://example.com/' } }), false);
  assert.equal(isTrustedSender({ sender: { mainFrame }, senderFrame: { url: 'file:///C:/index.html' } }), false);
  assert.equal(isTrustedSender(null), false);

  assert.equal(validDesktopMessage({ type: 'openFile' }), true);
  assert.equal(validDesktopMessage({ type: 'savePdf', revision: 1, diagrams: [] }), true);
  assert.equal(validDesktopMessage({ type: 'savePdf', revision: '1', diagrams: [] }), false);
  assert.equal(validDesktopMessage({ type: 'setMode', value: 'rtl' }), true);
  assert.equal(validDesktopMessage({ type: 'exec', command: 'calc.exe' }), false);
  assert.equal(validDesktopMessage({ type: 'readFile', path: 'C:\\Windows\\win.ini' }), false);

  assert.equal(isAllowedNetworkRequest('mdreader://app/index.html'), true);
  assert.equal(isAllowedNetworkRequest('mdreader://doc/1/0123456789abcdef01234567'), true);
  assert.equal(isAllowedNetworkRequest('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), true);
  assert.equal(isAllowedNetworkRequest('https://example.com/script.js'), false);
  assert.equal(isAllowedNetworkRequest('http://127.0.0.1:8080/'), false);
  assert.equal(isAllowedNetworkRequest('file:///C:/Windows/win.ini'), false);

  const csp = desktopCsp('abc123');
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'nonce-abc123' 'strict-dynamic'/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.doesNotMatch(csp, /https?:|file:/);

  const printCsp = desktopPrintCsp('xyz789');
  assert.match(printCsp, /script-src 'nonce-xyz789'/);
  assert.doesNotMatch(printCsp, /https?:|file:/);
});

test('desktop file validation handles Persian paths and spaces while rejecting UNC, traversal, and non-Markdown files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-desktop-sec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const persianDir = path.join(dir, 'اسناد فارسی با فاصله');
  fs.mkdirSync(persianDir, { recursive: true });
  const mdFile = path.join(persianDir, 'راهنمای پروژه ۱.md');
  const markdownFile = path.join(persianDir, 'notes file.markdown');
  const exeFile = path.join(persianDir, 'tool.exe');
  fs.writeFileSync(mdFile, '# سلام\n');
  fs.writeFileSync(markdownFile, '# Hello\n');
  fs.writeFileSync(exeFile, 'MZ');

  assert.equal(validateLocalMarkdownFile(mdFile), fs.realpathSync(mdFile));
  assert.equal(validateLocalMarkdownFile(markdownFile), fs.realpathSync(markdownFile));
  assert.equal(validateLocalMarkdownFile(exeFile), null);
  assert.equal(validateLocalMarkdownFile(persianDir), null);
  assert.equal(validateLocalMarkdownFile('\\\\server\\share\\doc.md'), null);
  assert.equal(validateLocalMarkdownFile('//server/share/doc.md'), null);
  assert.equal(validateLocalMarkdownFile('\\\\?\\UNC\\server\\share\\doc.md'), null);
  assert.equal(validateLocalMarkdownFile(mdFile + '\0.md'), null);
  assert.equal(isUncPath('\\\\fileserver\\docs\\a.md'), true);

  assert.equal(extractCliMarkdownPath(['MdReaderRTL.exe', '--flag', mdFile], true), fs.realpathSync(mdFile));
  assert.equal(extractCliMarkdownPath(['electron.exe', '.', mdFile], false), fs.realpathSync(mdFile));
  assert.equal(extractCliMarkdownPath(['MdReaderRTL.exe', exeFile], true), null);
});

test('desktop static asset allowlist blocks traversal, arbitrary files, and symlink escapes', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-assets-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const assets = path.join(root, 'assets');
  fs.mkdirSync(path.join(assets, 'media', 'fonts'), { recursive: true });
  fs.mkdirSync(path.join(assets, 'dist', 'chunks'), { recursive: true });
  fs.mkdirSync(path.join(assets, 'dist', 'katex', 'fonts'), { recursive: true });
  const css = path.join(assets, 'media', 'viewer.css');
  const chunk = path.join(assets, 'dist', 'chunks', 'flow-ABCD1234.js');
  const secret = path.join(root, 'secret.txt');
  fs.writeFileSync(css, 'body{}');
  fs.writeFileSync(chunk, 'export default 1;');
  fs.writeFileSync(secret, 'private');

  assert.equal(resolveStaticAppAsset('/media/viewer.css', assets)?.mime, 'text/css; charset=utf-8');
  assert.equal(resolveStaticAppAsset('/dist/chunks/flow-ABCD1234.js', assets)?.mime, 'text/javascript; charset=utf-8');
  assert.equal(resolveStaticAppAsset('/../secret.txt', assets), null);
  assert.equal(resolveStaticAppAsset('/dist/chunks/../../secret.txt', assets), null);
  assert.equal(resolveStaticAppAsset('/dist/main.js', assets), null);
  assert.equal(resolveStaticAppAsset('/media/viewer.css\0', assets), null);
  assert.equal(mimeForRaster('pic.png'), 'image/png');
  assert.equal(mimeForRaster('vector.svg'), null);
});

test('desktop config store persists validated preferences and bounds per-file modes', (t) => {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-cfg-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));

  const store = new DesktopConfigStore(userData);
  assert.equal(store.settingsFor(null).fontSize, 17);
  assert.equal(store.settingsFor(null).appearance, 'auto');

  store.setFontSize(22);
  store.setAppearance('dark');
  store.setMode('C:\\docs\\راهنما.md', 'rtl');

  const reloaded = new DesktopConfigStore(userData);
  const loadedSettings = reloaded.settingsFor('C:\\docs\\راهنما.md');
  assert.equal(loadedSettings.fontSize, 22);
  assert.equal(loadedSettings.appearance, 'dark');
  assert.equal(loadedSettings.mode, 'rtl');
  assert.equal(reloaded.settingsFor('C:\\docs\\other.md').mode, 'auto');

  // Corrupt JSON falls back safely to defaults.
  fs.writeFileSync(path.join(userData, 'settings.json'), '{broken json', 'utf8');
  const recovered = new DesktopConfigStore(userData);
  assert.equal(recovered.settingsFor(null).fontSize, 17);

  // Untrusted config values are sanitized and clamped.
  const sanitized = sanitizeStored({
    appearance: 'invalid',
    fontSize: 999,
    fontFamily: 'url(https://evil.invalid/font.woff2)',
    lineHeight: 0.1,
    documentWidth: 99999,
    modes: { 'a.md': 'rtl', 'b.md': 'invalid' },
  });
  assert.equal(sanitized.appearance, 'auto');
  assert.equal(sanitized.fontSize, 32);
  assert.equal(sanitized.fontFamily, '');
  assert.equal(sanitized.lineHeight, 1.2);
  assert.equal(sanitized.documentWidth, 1800);
  assert.deepEqual(sanitized.modes, { 'a.md': 'rtl' });
});

test('Store version mapping produces strictly monotonic nonzero four-part versions ending in 0', () => {
  assert.equal(storeVersionFromSemver('0.2.4'), '1.2.4.0');
  assert.equal(storeVersionFromSemver('0.9.10'), '1.9.10.0');
  assert.equal(storeVersionFromSemver('1.0.0'), '2.0.0.0');
  assert.equal(storeVersionFromSemver('2.3.4'), '3.3.4.0');
  assert.throws(() => storeVersionFromSemver('0.2.4-rc.1'));
});

test('shared shell renders desktop controls only when host is desktop', () => {
  const vscodeHtml = shell({ css: 'a', js: 'b', nonce: 'n', csp: "default-src 'none'" });
  assert.doesNotMatch(vscodeHtml, /id="open-file"|id="save-pdf"|id="empty-state"/);
  assert.match(vscodeHtml, />Editor theme</);

  const desktopHtml = shell({ css: 'a', js: 'b', nonce: 'n', csp: "default-src 'none'", host: 'desktop' });
  assert.match(desktopHtml, /id="open-file"/);
  assert.match(desktopHtml, /id="save-pdf"/);
  assert.match(desktopHtml, /id="empty-state"/);
  assert.match(desktopHtml, />System theme</);
});
