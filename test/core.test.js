'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { classifyLink, splitLink, validMessage, isRasterPath } = require('../src/policy');
const { localPaths } = require('../src/resources');
const { readerSettings, typography } = require('../src/settings');
const { printPage } = require('../src/print');
const { shell } = require('../src/shell');
const { isDiagramImage } = require('../src/diagram-policy');

test('link classification only admits explicit web/email, fragments, and relative files', () => {
  for (const href of ['https://example.org/', 'http://example.org/', 'mailto:docs@example.org']) {
    assert.equal(classifyLink(href), 'external');
  }
  for (const href of [
    'command:extension.doThing', 'file:///a.md', 'data:text/html,tag', 'javascript:scheme', 'vscode://file/a',
    '//example.org/file', '%2F%2Fexample.org/file', 'C:/docs/a.md', '%5Cfolder/file.md',
    'a%00.md', 'a%3Ab.md', '/absolute.md', 'https://a@example.org', 'https://', 'mailto:a%0Ab@example.org',
  ]) assert.equal(classifyLink(href), null, href);
  assert.equal(classifyLink('#%D8%B3%D9%84%D8%A7%D9%85'), 'anchor');
  assert.equal(classifyLink('#bad%20%'), null);
  assert.deepEqual(splitLink('../assets/%D9%86%D9%85%D9%88%D9%86%D9%87%20%23.png?size=small#%D9%81%D8%B5%D9%84'), {
    file: '../assets/نمونه #.png', fragment: 'فصل',
  });
  assert.ok(isRasterPath('assets/sample.JPEG?size=small#part'));
  assert.ok(!isRasterPath('asset.svg'));
  assert.ok(!isRasterPath('https://example.org/asset.png'));
});

test('resources resolve encoded assets, enforce roots, and reject symlink escapes', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-paths-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const workspace = path.join(folder, 'workspace');
  const nested = path.join(workspace, 'docs');
  const assets = path.join(workspace, 'assets');
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(assets);
  const image = path.join(assets, 'نمونه #.png');
  fs.writeFileSync(image, '');
  fs.writeFileSync(path.join(folder, 'private.md'), '');
  const resolve = localPaths(nested, workspace);
  const url = '../assets/' + encodeURIComponent('نمونه #.png') + '?v=2#part';
  assert.equal(resolve(url, true), fs.realpathSync(image));
  assert.equal(resolve('../assets/missing.png', true), null);
  assert.equal(resolve('../../private.md'), null);
  assert.equal(resolve('../assets/'), null);
  assert.equal(localPaths(nested)(url, true), null, 'standalone files use their own directory');
  fs.symlinkSync(folder, path.join(workspace, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(resolve('../external/private.md'), null);
});

test('webview message values and typography are bounded and validated', () => {
  for (const message of [null, {}, { type: 'setMode', value: 'bad' }, { type: 'print', diagrams: [] },
    { type: 'setAppearance', value: 'custom' }, { type: 'setFontSize', value: Infinity }, { type: 'link', href: 'command:test' }]) {
    assert.equal(validMessage(message), false);
  }
  assert.ok(validMessage({ type: 'print', diagrams: [], revision: 1 }));
  assert.ok(validMessage({ type: 'link', href: '../doc.md#عنوان' }));
  const defaults = readerSettings({}, 'invalid', 19);
  assert.equal(defaults.fontSize, 19);
  assert.equal(defaults.mode, 'auto');
  assert.equal(defaults.appearance, 'auto');
  const settings = readerSettings({
    fontSize: 100, lineHeight: 0, documentWidth: 5000,
    fontFamily: '"Noto Sans Arabic", Tahoma, sans-serif', codeFontFamily: 'url(http://example.org/font)',
  }, 'rtl');
  assert.equal(settings.fontSize, 32);
  assert.equal(settings.documentWidth, 1800);
  assert.equal(settings.lineHeight, 1.2);
  assert.equal(settings.fontFamily, '"Noto Sans Arabic", Tahoma, sans-serif');
  assert.equal(settings.codeFontFamily, '');
  assert.match(typography(settings), /--prose-font:"Noto Sans Arabic"/);
});

test('print HTML reuses typography and nonce CSP and inserts diagrams only as images', () => {
  const source = '<figure class="diagram" dir="ltr"><pre class="diagram-source"><code>source</code></pre></figure>';
  const payload = 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>').toString('base64');
  assert.ok(isDiagramImage(payload));
  const print = printPage({
    html: source + source, dir: 'rtl', settings: readerSettings({ lineHeight: 1.5 }, 'rtl', 21),
    title: 'A < B', css: 'file:///style.css', katexCss: 'file:///katex.min.css', scriptNonce: 'test-nonce',
    diagrams: [{ index: 0, payload }, { index: 1, payload: 'javascript:scheme' }],
  });
  assert.match(print, /<title>A &lt; B<\/title>/);
  assert.match(print, /style="--fs:21px;--line-height:1.5/);
  assert.match(print, /id="content" dir="rtl"/);
  assert.match(print, /img-src file: data:; font-src file:/);
  assert.match(print, /script-src 'nonce-test-nonce'/);
  assert.equal((print.match(/data:image\/svg\+xml;base64,/g) || []).length, 1);
  assert.match(print, /<pre class="diagram-source">/);
  assert.doesNotMatch(print, /<svg|javascript:/);
});

test('webview shell escapes attributes and applies the CSP before executable code', () => {
  const html = shell({ css: 'a"b', js: 'viewer.js', nonce: 'abc', csp: "default-src 'none'; script-src 'nonce-abc'" });
  assert.match(html, /href="a&quot;b"/);
  assert.match(html, /<script[^>]*nonce="abc"[^>]*src="viewer.js"/);
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<script'));
});
