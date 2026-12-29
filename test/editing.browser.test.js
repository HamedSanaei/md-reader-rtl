'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { shell } = require('../src/shell');
const { applyChange, applicableChange } = require('../src/editing');
const { render } = require('../src/render');
const { languagePayload } = require('../src/i18n');

test('lazy Source and Visual editing share revisioned text and preserve opaque Markdown', { timeout: 45_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const client = await page.context().newCDPSession(page);
  await client.send('Performance.enable');
  const heapMiB = async () => {
    const { metrics } = await client.send('Performance.getMetrics');
    return Number((metrics.find(({ name }) => name === 'JSHeapUsedSize').value / (1024 * 1024)).toFixed(2));
  };
  const errors = [];
  const editorAssets = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = 'http://127.0.0.1:34911';
  const root = path.resolve(__dirname, '..');
  const nonce = 'edit-fixture';
  const session = '2cbabc58-fa8f-444d-a8fc-f290695476f9';
  const untouched = [
    '---\ntitle: "نمونه"\n---',
    '```mermaid\nflowchart TD\n A --> B\n```',
    '> [!NOTE]\n> preserve spacing ',
    'A footnote[^one] and $x^2$.\n\n[^one]: detail',
    '<img src=x onerror="window.pastedXss = true">',
  ].join('\n\n');
  let source = untouched + '\n\nA paragraph کلید\u200cواژه.\n\n| API | فارسی |\n| --- | ---: |\n| One | دو |\n';
  let revision = 0;
  let hold = false;
  let heldEdit;
  let saved = '';
  const posts = [];
  let saveOutcome = 'saved';
  const push = (payload) => page.evaluate((data) => window.sendHost(data), payload);
  const state = (extra = {}) => ({ type: 'editorState', session, revision, source, dirty: Boolean(revision), ...extra });
  const preview = (rendered = render(source)) => ({
    type: 'render', editorAvailable: true, revision, ...rendered, mode: 'auto', fontSize: 17,
    appearance: 'light', ui: languagePayload('en'),
  });
  await page.exposeFunction('hostMessage', async (message) => {
    posts.push(message.type);
    if (message.type === 'ready') await push(preview());
    if (message.type === 'editorMode') await push(state({ mode: message.value }));
    if (message.type === 'editorEdit') {
      assert.equal(applicableChange(source, message.change), true);
      if (hold) { heldEdit = message; return; }
      assert.equal(message.revision, revision);
      source = applyChange(source, message.change);
      revision++;
      await push(state({ request: message.request, accepted: true }));
      await push(preview());
    }
    if (message.type === 'editorSave' && message.revision === revision) {
      if (saveOutcome === 'saved') {
        saved = source;
        await push(state({ dirty: false }));
      }
      await push({ type: 'editorSaveResult', session, request: message.request, result: saveOutcome });
    }
  });
  await page.addInitScript(() => {
    window.MdReaderHost = {
      isDesktop: true,
      postMessage: window.hostMessage,
      onMessage: (listener) => { window.sendHost = listener; },
      getState: () => ({}),
      setState: () => {},
    };
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    assert.equal(url.origin, origin);
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: shell({
        host: 'desktop', css: '/media/viewer.css', js: '/media/viewer.js',
        navigation: '/media/navigation.js', editor: '/dist/editor.js', nonce,
        csp: `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'`,
      }) });
    }
    if (/^\/dist\/(?:editor\.js|chunks\/[\w.-]+\.js)$/.test(url.pathname)) editorAssets.push(url.pathname);
    if (!/^\/(?:media\/(?:viewer\.(?:js|css)|navigation\.js|fonts\/[\w.-]+\.woff2)|dist\/(?:editor\.js|chunks\/[\w.-]+\.js))$/.test(url.pathname)) {
      return route.fulfill({ status: 404 });
    }
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ contentType: types[path.extname(url.pathname)], body: await fs.readFile(path.join(root, url.pathname.slice(1))) });
  });
  const readerStarted = performance.now();
  await page.goto(origin);
  await page.locator('#content table').waitFor();
  const reader = { ms: Math.round(performance.now() - readerStarted), heapMiB: await heapMiB() };
  assert.deepEqual(editorAssets, []);
  const rawStarted = performance.now();
  await page.locator('#edit').click();
  const raw = page.locator('#markdown-source');
  await raw.waitFor();
  const sourceEditor = { ms: Math.round(performance.now() - rawStarted), heapMiB: await heapMiB() };
  assert.equal(await raw.inputValue(), source);
  assert.ok(editorAssets.includes('/dist/editor.js'));
  assert.equal(editorAssets.some((asset) => asset.includes('visual-editor')), false);
  const replacement = source.replace('A paragraph', 'ویرایش متن');
  await raw.dispatchEvent('compositionstart');
  await raw.fill(replacement);
  assert.equal(revision, 0);
  await raw.dispatchEvent('compositionend');
  await page.getByRole('button', { name: 'Live preview', exact: true }).click();
  await page.locator('#content').getByText('ویرایش متن کلید‌واژه.').waitFor();

  const visualStarted = performance.now();
  await page.locator('#visual-mode').click();
  await page.locator('#markdown-visual .visual-block p', { hasText: 'ویرایش متن' }).click();
  const prose = page.locator('.ProseMirror');
  await prose.waitFor();
  const visualEditor = { ms: Math.round(performance.now() - visualStarted), heapMiB: await heapMiB() };
  assert.equal(await page.getByRole('button', { name: 'Edit the source of this block' }).count() >= 4, true);
  const originalMarkdown = source;
  await prose.press('Control+a');
  const editStarted = performance.now();
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await prose.locator('strong').waitFor();
  const renderedBold = page.locator('#content strong', { hasText: 'ویرایش' });
  await renderedBold.waitFor();
  t.diagnostic(JSON.stringify({ reader, sourceEditor, visualEditor, editToPreviewMs: Math.round(performance.now() - editStarted) }));
  assert.ok(source.startsWith(untouched));
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await renderedBold.waitFor({ state: 'detached' });
  assert.equal(source, originalMarkdown);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await renderedBold.waitFor();

  await prose.evaluate((element) => {
    const data = new DataTransfer();
    data.setData('text/plain', ' pasted');
    data.setData('text/html', '<img src=x onerror="window.pastedXss=true">');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.waitForFunction(() => document.getElementById('content').textContent.includes('pasted'));
  assert.equal(await page.evaluate(() => window.pastedXss), undefined);
  assert.ok(source.startsWith(untouched));

  await t.test('a following table stays selectable after growing the active paragraph', async () => {
    await prose.press('End');
    await page.keyboard.insertText(' نمو🙂'.repeat(25));
    await page.waitForFunction(() => document.querySelector('#content').textContent.includes('نمو🙂'));
    await page.locator('#markdown-visual .visual-block td').first().click();
    await prose.locator('table').waitFor({ timeout: 2500 });
  });
  await page.locator('#markdown-visual .visual-block td').first().click();
  await t.test('unsupported multiline cell paste leaves the canonical table and a recovery action', async () => {
    const before = source;
    await prose.evaluate((element) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'one\ntwo');
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.getByRole('button', { name: 'Copy attempted edit and open Source' }).waitFor();
    assert.equal(source, before);
    await page.getByRole('button', { name: 'Load current text', exact: true }).click();
    await page.locator('#markdown-visual .visual-block td').first().click();
  });
  await page.getByRole('button', { name: 'Add column', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#content tr')?.children.length === 3);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('All changes saved', { exact: true }).waitFor();
  assert.equal(saved, source);

  await page.locator('#edit').click();
  await t.test('queued Ctrl+S waits for IME input and reports a failed or stale save', async () => {
    const start = posts.length;
    saveOutcome = 'failed';
    await raw.dispatchEvent('compositionstart');
    await raw.fill(source + '\n\nنوشتن\u200c🙂');
    await raw.press('Control+s');
    assert.ok(!posts.slice(start).includes('editorSave'));
    await raw.dispatchEvent('compositionend');
    await page.getByText('Could not save. The draft is still open.', { exact: true }).waitFor();
    assert.match(await raw.inputValue(), /نوشتن\u200c🙂/);
    saveOutcome = 'stale';
    await raw.press('Control+s');
    await page.getByText('The document changed before saving. Review the latest text and try again.', { exact: true }).waitFor();
    assert.match(await raw.inputValue(), /نوشتن\u200c🙂/);
    saveOutcome = 'saved';
  });
  hold = true;
  await raw.fill(source + '\nUnsent draft');
  while (!heldEdit) await new Promise((resolve) => setTimeout(resolve, 20));
  await t.test('held typing blocks Reader, Print and PDF until the edit is acknowledged', async () => {
    const previous = posts.length;
    await page.locator('#read-mode').click();
    await page.locator('#print').click();
    await page.locator('#save-pdf').click();
    await page.waitForTimeout(80);
    assert.equal(await raw.isVisible(), true);
    assert.deepEqual(posts.slice(previous).filter((type) => ['editorMode', 'print', 'savePdf'].includes(type)), []);
  });
  source += '\nAnother editor update';
  revision++;
  await push(state({ request: heldEdit.request, accepted: false }));
  await page.getByRole('button', { name: 'Copy draft', exact: true }).waitFor();
  assert.match(await raw.inputValue(), /Unsent draft/);
  await page.getByRole('button', { name: 'Load current text', exact: true }).click();
  assert.equal(await raw.inputValue(), source);
  assert.deepEqual(errors, []);

  await t.test('Reader cannot hide Save As during a disk conflict', async () => {
    await push(state({ conflict: true }));
    await page.locator('#read-mode').click();
    assert.equal(await raw.isVisible(), true);
    assert.equal(await page.getByRole('button', { name: 'Save As', exact: true }).isEnabled(), true);
    await push(state({ conflict: false }));
  });

  await t.test('shortening, deletion, middle changes and EOF insertion preserve neighboring bytes', async () => {
    hold = false;
    const first = 'First paragraph فارسی\u200c🙂';
    const middle = 'Middle العربية';
    const table = '| A | B |\n| --- | --- |\n| one | two |';
    const opaque = '~~~mermaid\nflowchart TD\n  A --> B\n~~~';
    source = [first, middle, table, opaque].join('\n\n');
    revision++;
    await push({ ...preview(), resetEditor: true });
    await page.locator('#visual-mode').click();
    await page.locator('#markdown-visual .visual-block p', { hasText: first }).click();
    await prose.press('Control+a');
    await page.keyboard.insertText('Short 🙂');
    await page.waitForFunction(() => document.querySelector('#content').textContent.includes('Short 🙂'));
    assert.equal(source, ['Short 🙂', middle, table, opaque].join('\n\n'));
    await page.locator('#markdown-visual .visual-block p', { hasText: middle }).click();
    await prose.getByText(middle).waitFor();
    await page.locator('#markdown-visual .visual-block p', { hasText: 'Short 🙂' }).click();
    await prose.press('Control+a');
    await prose.press('Backspace');
    await page.waitForFunction(() => !document.querySelector('#content').textContent.includes('Short 🙂'));
    await page.locator('#markdown-visual .visual-block p', { hasText: middle }).click();
    await prose.getByText(middle).waitFor();
    await prose.press('End');
    await page.keyboard.insertText(' revised');
    await page.waitForFunction(() => document.querySelector('#content').textContent.includes('revised'));
    await page.getByRole('button', { name: 'Edit the source of this block' }).click();
    assert.equal(await page.locator('#markdown-visual textarea').inputValue(), opaque);
    await page.locator('#markdown-visual .visual-block td').first().click();
    await prose.locator('table').waitFor();
    await page.getByRole('button', { name: 'Add a block' }).click();
    await page.keyboard.insertText('Appended 🙂');
    await page.waitForFunction(() => document.querySelector('#content').textContent.includes('Appended 🙂'));
    assert.equal(source, '\n\n' + [middle + ' revised', table, opaque, 'Appended 🙂'].join('\n\n'));
  });

  await t.test('Visual budgets keep a long Raw document intact and bound many blocks', async () => {
    const fixtures = [
      { label: 'bilingual project fixture', text: await fs.readFile(path.join(root, 'test/fixtures/preview.md'), 'utf8'), editable: true },
      { label: 'many small blocks', text: 'فارسی\u200c 🙂 and English.\n\n'.repeat(420), editable: true },
      { label: 'large opaque block', text: 'Readable paragraph\n\n~~~text\n' + 'opaque text\n'.repeat(3000) + '~~~', editable: true },
      { label: 'above block budget', text: 'فارسی\u200c 🙂 and English.\n\n'.repeat(530), editable: false },
      { label: 'long Raw', text: '~~~text\n' + 'mixed متن\u200c🙂\n'.repeat(11_000) + '~~~', editable: false },
    ];
    for (const { label, text, editable } of fixtures) {
      source = text.replace(/\r\n/g, '\n');
      revision++;
      // Isolate editor timing from the separate large-document Reader render benchmark.
      await push({ ...preview({ html: '<h1>Editing performance fixture</h1>', dir: 'ltr', headings: [] }), resetEditor: true });
      const started = performance.now();
      await page.locator('#visual-mode').click();
      if (!editable) {
        await raw.waitFor();
        assert.equal(await raw.inputValue(), source);
        assert.equal(await page.locator('#markdown-visual').isVisible(), false);
      } else {
        const item = page.locator('#markdown-visual .visual-block p').first();
        await item.waitFor();
        const open = performance.now();
        await item.click();
        await prose.waitFor();
        if (label === 'large opaque block') {
          await page.getByRole('button', { name: 'Edit the source of this block' }).click();
          assert.ok((await page.locator('#markdown-visual textarea').inputValue()).length > 32 * 1024);
        } else await page.locator('#markdown-visual .visual-block p').last().click();
        t.diagnostic(label + ' block selection/switch ms ' + Math.round(performance.now() - open));
      }
      t.diagnostic(JSON.stringify({ label, sourceBytes: Buffer.byteLength(source), ms: Math.round(performance.now() - started), heapMiB: await heapMiB() }));
    }
  });
});
