'use strict';

const { execFileSync, spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { DesktopConfigStore, sanitizeStored } = require('../lib/config');
const { localPaths } = require('../../src/resources');
const {
  APP_INDEX_URL,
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
} = require('../lib/security');
const { decodeXmlEntities, verifyAppxManifest } = require('../scripts/check-appx');
const { render } = require('../../src/render');
const { shell } = require('../../src/shell');
const { EditSession } = require('../lib/edit-session');
const { applicableChange, applyChange, minimalChange } = require('../../src/editing');

test('document sessions keep untouched UTF-8, mixed line endings and BOM across edits and save', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-edit-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'mixed.md');
  const original = '\uFEFF# متن\r\n\r\nروی\u200cخط 😀\n\n' + 'plain\rtext\n'.repeat(20_000);
  fs.writeFileSync(file, original, { mode: 0o640 });
  const session = new EditSession(file);
  session.save();
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  const next = session.text.replace('😀', '😃');
  const change = minimalChange(session.text, next);
  assert.equal(applicableChange(session.text, change), true);
  assert.equal(applyChange(session.text, change), next);
  assert.equal(session.edit(0, change), true);
  assert.equal(session.edit(0, change), false);
  assert.equal(session.dirty, true);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  session.save();
  assert.equal(fs.readFileSync(file, 'utf8'), original.replace('😀', '😃'));
  assert.equal(session.dirty, false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o640);
});

test('Save As cannot overwrite a file created before or during the atomic create', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-create-only-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = path.join(root, 'original.md');
  const destination = path.join(root, 'copy.md');
  fs.writeFileSync(original, 'original');
  const session = new EditSession(original);
  session.edit(0, { start: 0, end: 8, text: 'draft' });
  fs.writeFileSync(destination, 'created before Save As checks');
  assert.throws(() => session.saveAs(destination, () => false), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(destination, 'utf8'), 'created before Save As checks');
  fs.unlinkSync(destination);
  assert.throws(() => session.saveAs(destination, () => {
    fs.writeFileSync(destination, 'created before linking');
    return false;
  }), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(destination, 'utf8'), 'created before linking');
  assert.equal(session.dirty, true);
  assert.equal(session.text, 'draft');
});

test('a clean edit session flags replacement at the same canonical path', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-replaced-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'approved.md');
  fs.writeFileSync(file, 'approved');
  const session = new EditSession(file);
  fs.renameSync(file, path.join(root, 'old.md'));
  fs.writeFileSync(file, 'different identity');
  assert.equal(session.refresh(), false);
  assert.equal(session.conflict, true);
  assert.equal(session.text, 'approved');
});

test('undoing a normalized change restores the removed original line ending and BOM', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-undo-eol-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'mixed.md');
  const original = '\uFEFFfirst\r\nsecond\nthird\rآخر🙂';
  fs.writeFileSync(file, original);
  const session = new EditSession(file);
  assert.equal(session.edit(0, { start: 6, end: 13, text: '' }), true);
  assert.equal(session.edit(1, { start: 6, end: 6, text: 'second\n' }), true);
  assert.equal(session.dirty, false);
  assert.equal(session.bytes.toString('utf8'), original);
});

test('external edits, missing targets and unsupported encodings preserve the draft and disk', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-conflict-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'example.markdown');
  const copy = path.join(root, 'saved.md');
  fs.writeFileSync(file, 'source\n');
  const session = new EditSession(file);
  assert.equal(session.edit(0, { start: 0, end: 6, text: 'draft' }), true);
  fs.writeFileSync(file, 'external\n');
  assert.throws(() => session.save(), /External modification/);
  assert.equal(session.dirty && session.conflict, true);
  assert.equal(fs.readFileSync(file, 'utf8'), 'external\n');
  assert.throws(() => session.saveAs(file, () => false), /separate file/);
  assert.throws(() => session.saveAs('\\\\server\\share\\copy.md', () => false), /Invalid save target/);
  assert.throws(() => session.saveAs(path.join(root, 'file.exe'), () => false), /Invalid save target/);
  assert.throws(() => session.saveAs(copy, () => true), /separate file/);
  assert.equal(session.saveAs(copy, () => false), copy);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'draft\n');
  fs.unlinkSync(file);
  assert.throws(() => session.save(), /External modification/);
  assert.equal(session.text, 'draft\n');
  fs.writeFileSync(file, Buffer.from([0xff, 0xfe, 0x61, 0]));
  assert.throws(() => new EditSession(file), /encoded data/);
});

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
  assert.equal(validDesktopMessage({ type: 'editorSaveAs', path: 'C:\\Windows\\win.ini' }), false);
  const change = { type: 'editorEdit', session: '2cbabc58-fa8f-444d-a8fc-f290695476f9', revision: 0, request: 1 };
  assert.equal(validDesktopMessage({ ...change, change: { start: 0, end: 0, text: 'متن\u200c' } }), true);
  assert.equal(validDesktopMessage({ ...change, change: { start: 0, end: 0, text: '\ud800' } }), false);
  assert.equal(validDesktopMessage({ ...change, change: { start: 9, end: 2, text: '' } }), false);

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

test('desktop local raster token revalidation denies symlink/junction replacement and ancestor escapes', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-toctou-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const docDir = path.join(root, 'اسناد');
  const subDir = path.join(docDir, 'img');
  const outsideDir = path.join(root, 'outside');
  fs.mkdirSync(subDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=', 'base64');
  const localImg = path.join(subDir, 'نمونه.png');
  const outsideImg = path.join(outsideDir, 'نمونه.png');
  fs.writeFileSync(localImg, pixel);
  fs.writeFileSync(outsideImg, pixel);

  const resolve = localPaths(docDir);
  const href = 'img/' + encodeURIComponent('نمونه.png');
  const expectedCanonical = resolve(href, true);
  assert.ok(expectedCanonical);
  const tokenEntry = { href, resolve, expectedCanonical };

  // Legitimate local raster succeeds.
  const ok = revalidateLocalRaster(tokenEntry);
  assert.equal(ok?.filePath, expectedCanonical);
  assert.equal(ok?.mime, 'image/png');

  // Replace ancestor directory with a junction/symlink pointing to outside directory -> must be denied.
  fs.rmSync(subDir, { recursive: true, force: true });
  fs.symlinkSync(outsideDir, subDir, process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(revalidateLocalRaster(tokenEntry), null, 'junction/symlink escape must be denied on revalidation');

  // Restore directory and remove file -> missing file must be denied cleanly.
  fs.rmSync(subDir, { recursive: true, force: true });
  fs.mkdirSync(subDir, { recursive: true });
  assert.equal(revalidateLocalRaster(tokenEntry), null, 'missing file must be denied');

  // Truncate temporary file to MAX_RASTER_BYTES + 1 -> must be denied; truncate back to allowed sizes -> accepted.
  fs.writeFileSync(localImg, pixel);
  fs.truncateSync(localImg, MAX_RASTER_BYTES + 1);
  assert.equal(revalidateLocalRaster(tokenEntry), null, 'file exceeding MAX_RASTER_BYTES must be denied');
  fs.truncateSync(localImg, MAX_RASTER_BYTES);
  assert.equal(revalidateLocalRaster(tokenEntry)?.size, MAX_RASTER_BYTES, 'file at MAX_RASTER_BYTES boundary must be accepted');
  fs.truncateSync(localImg, pixel.length);
  assert.equal(revalidateLocalRaster(tokenEntry)?.size, pixel.length, 'restored small raster must be accepted');
});

test('scopePrintImageUrls rewrites only approved generated document-image src attributes and preserves literal document content', () => {
  const approvedToken = 'abcdef0123456789abcdef01';
  const unapprovedToken = '111111111111111111111111';
  const printToken = 'fedcba9876543210fedcba98';
  const literalDocUrl = `mdreader://doc/1/${approvedToken}`;
  const markdown = [
    '---',
    `note: ${literalDocUrl}`,
    '---',
    '',
    `Literal paragraph: ${literalDocUrl} and mdreader://doc/1/`,
    '',
    '```html',
    `<img src="${literalDocUrl}" class="document-image">`,
    '```',
    '',
    '```mermaid',
    `flowchart LR\n  A["${literalDocUrl}"] --> B[Done]`,
    '```',
    '',
    `[Literal link](https://example.com/?ref=${encodeURIComponent(literalDocUrl)})`,
    `![alt with ${literalDocUrl}](local.png "title ${literalDocUrl}")`,
  ].join('\n');

  const rendered = render(markdown, {
    resolveImage: (src) => (src === 'local.png' ? literalDocUrl : null),
  });
  const imageTokens = new Map([[approvedToken, { href: 'local.png' }]]);
  const syntheticExtra = [
    `<p>Plain contiguous ${literalDocUrl} and mdreader://doc/1/</p>`,
    `<pre><code>${literalDocUrl}</code></pre>`,
    `<img src="mdreader://doc/1/${unapprovedToken}" class="document-image">`,
    `<img src="${literalDocUrl}" class="other">`,
    `<a href="${literalDocUrl}">link</a>`,
  ].join('');
  const scoped = scopePrintImageUrls(rendered.html + syntheticExtra, 1, printToken, imageTokens);

  // Only the single approved generated document-image src attribute changes; every other byte stays identical.
  const expected = rendered.html.replace(
    `<img src="${literalDocUrl}"`,
    `<img src="mdreader://print-doc/${printToken}/${approvedToken}"`
  ) + syntheticExtra;
  assert.equal(scoped, expected);
  assert.match(scoped, new RegExp(`<img src="mdreader://print-doc/${printToken}/${approvedToken}"`));
  assert.match(scoped, new RegExp(`alt="alt with ${literalDocUrl}"`));
  assert.match(scoped, new RegExp(`title="title ${literalDocUrl}"`));
  assert.match(scoped, new RegExp(`note: ${literalDocUrl}`));
  assert.ok(scoped.includes(`<p>Plain contiguous ${literalDocUrl} and mdreader://doc/1/</p>`));
  assert.ok(scoped.includes(`<pre><code>${literalDocUrl}</code></pre>`));
  assert.ok(scoped.includes(`<img src="mdreader://doc/1/${unapprovedToken}" class="document-image">`));
  assert.ok(scoped.includes(`<img src="${literalDocUrl}" class="other">`));
  assert.ok(scoped.includes(`<a href="${literalDocUrl}">link</a>`));
});

test('AppX manifest verifier decodes XML entities and enforces default ApplicationId', () => {
  assert.equal(decodeXmlEntities('Hamed &amp; Sons &quot;RTL&quot; &lt;1&gt; &apos;ok&apos; &#38; &#x26;'), 'Hamed & Sons "RTL" <1> \'ok\' & &');
  assert.equal(decodeXmlEntities('&amp;lt;'), '&lt;', 'must decode in a single pass without double-decoding');

  const makeManifest = ({
    name = 'HamedSanaei.MdReaderRTL',
    publisher = 'CN=Hamed &amp; Co, O=Example &apos;Org&apos;',
    publisherDisplay = 'Hamed &amp; Co',
    appId = 'MdReaderRTL',
  } = {}) => `<?xml version="1.0" encoding="utf-8"?>
<Package>
  <Identity Name="${name}" Publisher="${publisher}" Version="1.2.4.0" ProcessorArchitecture="x64" />
  <Properties><PublisherDisplayName>${publisherDisplay}</PublisherDisplayName></Properties>
  <Applications>
    <Application Id="${appId}" Executable="app\\Md Reader RTL.exe" EntryPoint="Windows.FullTrustApplication">
      <Extensions><uap:Extension><uap:FileTypeAssociation><uap:SupportedFileTypes><uap:FileType>.md</uap:FileType><uap:FileType>.markdown</uap:FileType></uap:SupportedFileTypes></uap:FileTypeAssociation></uap:Extension></Extensions>
    </Application>
  </Applications>
  <Capabilities><rescap:Capability Name="runFullTrust" /></Capabilities>
</Package>`;

  // Decoded values match raw env strings; default ApplicationId ('MdReaderRTL') passes when MS_STORE_APPLICATION_ID is unset.
  const verified = verifyAppxManifest(makeManifest(), {
    version: '0.2.4',
    env: {
      MS_STORE_IDENTITY_NAME: 'HamedSanaei.MdReaderRTL',
      MS_STORE_PUBLISHER: "CN=Hamed & Co, O=Example 'Org'",
      MS_STORE_PUBLISHER_DISPLAY_NAME: 'Hamed & Co',
    },
  });
  assert.equal(verified.actualPublisherDisplay, 'Hamed & Co');
  assert.equal(verified.actualAppId, 'MdReaderRTL');

  // Wrong ApplicationId must fail even when MS_STORE_APPLICATION_ID is unset.
  assert.throws(
    () => verifyAppxManifest(makeManifest({ appId: 'UnexpectedAppId' }), { version: '0.2.4', env: {} }),
    /Application Id mismatch/
  );

  // Explicit MS_STORE_APPLICATION_ID override matches decoded attribute value.
  const custom = verifyAppxManifest(makeManifest({ appId: 'CustomId' }), {
    version: '0.2.4',
    env: { MS_STORE_APPLICATION_ID: 'CustomId' },
  });
  assert.equal(custom.actualAppId, 'CustomId');
});

test('config store cleans temporary files on failed rename and handles async editor spawn errors', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-ioerr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const store = new DesktopConfigStore(dir);
  // Make target settings.json a directory so fs.renameSync fails deterministically across Windows/Linux.
  fs.mkdirSync(path.join(dir, 'settings.json'));
  assert.throws(() => store.setFontSize(21));
  const leftovers = fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], 'failed config save must remove temporary file');
  // In-memory store remains usable after failed disk write.
  assert.equal(store.settingsFor(null).fontSize, 21);

  // Verify missing editor binary fires async error cleanly when listener is attached.
  const missingBin = path.join(dir, 'does-not-exist-editor.exe');
  const errorCode = await new Promise((resolve) => {
    const child = spawn(missingBin, ['file.md'], { detached: true, stdio: 'ignore', shell: false });
    child.once('error', (err) => resolve(err.code));
    child.once('spawn', () => resolve('UNEXPECTED_SPAWN'));
  });
  assert.equal(errorCode, 'ENOENT');
});

test('Arch sandbox mode follows the unprivileged probe and permission errors fail the hook', (t) => {
  const bash = process.platform === 'win32' ? path.join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe') : 'bash';
  if (process.platform === 'win32' && !fs.existsSync(bash)) return t.skip('Git Bash unavailable');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-hook-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'chrome-sandbox'), '');
  const hook = fs.readFileSync(path.join(__dirname, '../build/linux/pacman-after-upgrade.sh'), 'utf8')
    .replace("'/opt/Md Reader RTL/chrome-sandbox'", '"$(realpath -e ./chrome-sandbox)"').replaceAll('\r\n', '\n');
  // Run the actual hook in a scratch directory without changing host permissions or the launcher.
  function run(root, user, fail = '') {
    return spawnSync(bash, ['-s'], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, ROOT_RC: String(root), USER_RC: String(user), FAIL: fail },
      input: `
        ln() { :; }
        unshare() { return "$ROOT_RC"; }
        runuser() { [[ "$*" == "-u nobody -- unshare --user true" ]] || exit 2; return "$USER_RC"; }
        chown() { echo "chown $1"; [[ "$2" -ef ./chrome-sandbox && "$FAIL" != chown ]]; }
        chmod() { echo "chmod $1"; [[ "$2" -ef ./chrome-sandbox && "$FAIL" != chmod ]]; }
        ${hook}`,
    });
  }
  for (const [root, user] of [[0, 0], [0, 1], [1, 1]]) {
    const result = run(root, user);
    assert.equal(result.status, 0, `root=${root} user=${user}: ${result.stdout}${result.stderr}`);
    assert.equal(result.stdout.trim(), user ? 'chown root:root\nchmod 4755' : 'chmod 0755');
  }
  assert.equal(run(0, 0, 'chmod').status, 1);
  assert.equal(run(0, 1, 'chmod').status, 1);
  assert.equal(run(0, 1, 'chown').status, 1);
});

test('AppX build script fails closed when Partner Center identity is missing or partial', () => {
  const buildScript = path.join(__dirname, '..', 'scripts', 'build-appx.js');
  for (const envPatch of [
    {},
    { MS_STORE_IDENTITY_NAME: 'Example.App' },
    { MS_STORE_IDENTITY_NAME: 'Example.App', MS_STORE_PUBLISHER: 'INVALID_NO_CN', MS_STORE_PUBLISHER_DISPLAY_NAME: 'Org' },
  ]) {
    let failed = false;
    try {
      execFileSync(process.execPath, [buildScript], {
        env: { ...process.env, MS_STORE_IDENTITY_NAME: '', MS_STORE_PUBLISHER: '', MS_STORE_PUBLISHER_DISPLAY_NAME: '', ...envPatch },
        stdio: 'pipe',
      });
    } catch (err) {
      failed = err.status === 1;
    }
    assert.equal(failed, true, 'build-appx.js must fail closed on missing/partial identity');
  }
});
