'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { test } = require('node:test');
const { chromium } = require('playwright');
const { AxeBuilder } = require('@axe-core/playwright');
const { shell } = require('../src/shell');
const { applyChange, applicableChange, MAX_VISUAL_LENGTH, MAX_VISUAL_RECOVERY } = require('../src/editing');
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
    if (message.type === 'editorCopyDraft') {
      await push({ type: 'editorCopyResult', session, request: message.request, ok: true });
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
  await t.test('unsupported multiline cell paste leaves the canonical table and non-destructive recovery actions', async () => {
    const before = source;
    await prose.evaluate((element) => {
      const data = new DataTransfer();
      data.setData('text/plain', 'one\ntwo');
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.getByRole('button', { name: 'Copy draft', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Open Source', exact: true }).waitFor();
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

test('FIX 1: end-to-end bounded Visual recovery, opaque bounds, and non-destructive copy/openSource handling', { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = 'http://127.0.0.1:34912';
  const root = path.resolve(__dirname, '..');
  const nonce = 'recovery-fixture';
  const session = '6a1455f7-4db2-432b-82d2-2409f4c4d84c';
  let source = '# Title\n\nIntro paragraph\n\n| A | B |\n| --- | --- |\n| one | two |\n\n~~~mermaid\nflowchart TD\nA --> B\n~~~\n';
  let revision = 0;
  let holdEdit = false;
  let holdDraftReceipt = false;
  let copyShouldFail = false;
  let copiedPayloads = [];
  let posted = [];
  let latestRetainedDraft = null;
  const push = (payload) => page.evaluate((data) => window.sendHost(data), payload);
  const state = (extra = {}) => ({ type: 'editorState', session, revision, source, dirty: Boolean(revision), ...extra });
  const preview = () => ({
    type: 'render', editorAvailable: true, revision, html: '<h1>Title</h1>', dir: 'ltr', headings: [],
    mode: 'auto', fontSize: 17, appearance: 'light', ui: languagePayload('en'),
  });
  await page.exposeFunction('hostMessage', async (message) => {
    posted.push(message);
    if (message.type === 'ready') await push(preview());
    if (message.type === 'editorMode') await push(state({ mode: message.value }));
    if (message.type === 'editorDraft') {
      assert.ok(message.value.length <= MAX_VISUAL_LENGTH, 'editorDraft value must stay within MAX_VISUAL_LENGTH');
      if (message.attempt !== undefined) {
        assert.ok(message.attempt.length <= MAX_VISUAL_RECOVERY, 'editorDraft attempt must stay within MAX_VISUAL_RECOVERY');
      }
      latestRetainedDraft = message;
      if (!holdDraftReceipt) {
        await push({ type: 'editorDraftReceipt', session, sequence: message.sequence, retained: true });
      }
    }
    if (message.type === 'editorEdit') {
      if (holdEdit) return;
      source = applyChange(source, message.change);
      revision++;
      await push(state({ request: message.request, accepted: true }));
    }
    if (message.type === 'editorCopyDraft') {
      if (!copyShouldFail) copiedPayloads.push(message.value);
      await push({ type: 'editorCopyResult', session, request: message.request, ok: !copyShouldFail });
    }
  });
  await page.addInitScript(() => {
    window.__throwNextPost = false;
    window.MdReaderHost = {
      isDesktop: false,
      postMessage: (msg) => {
        if (window.__throwNextPost) {
          window.__throwNextPost = false;
          throw new Error('Simulated IPC send failure');
        }
        return window.hostMessage(msg);
      },
      onMessage: (listener) => { window.sendHost = listener; },
      getState: () => ({}),
      setState: () => {},
    };
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: shell({
        host: 'vscode', css: '/media/viewer.css', js: '/media/viewer.js',
        navigation: '/media/navigation.js', editor: '/dist/editor.js', nonce,
        csp: `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'`,
      }) });
    }
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ contentType: types[path.extname(url.pathname)], body: await fs.readFile(path.join(root, url.pathname.slice(1))) });
  });

  await page.goto(origin);
  await page.locator('#content h1').waitFor();
  await page.locator('#visual-mode').click();
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Intro paragraph' }).click();
  const prose = page.locator('.ProseMirror');
  await prose.waitFor();

  const pasteInto = (locator, text) => locator.evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);

  // 1. Single oversized paste > MAX_VISUAL_LENGTH is explicitly rejected before application (never silently truncated).
  const initialSource = source;
  await pasteInto(prose, 'Z'.repeat(MAX_VISUAL_LENGTH + 50));
  await page.locator('#reader-status').getByText(/exceeds the Visual recovery limit/i).waitFor();
  assert.equal(await prose.innerText(), 'Intro paragraph');
  assert.equal(source, initialSource);

  // 2. Repeated individually valid 120 KiB pastes stop at the recovery boundary without adopting unrecoverable growth.
  const chunkSize = 120 * 1024;
  let admittedCount = 0;
  let lastAdmittedText = '';
  for (let i = 1; i <= 5; i++) {
    const marker = `PASTE_${i}_`;
    const payload = marker + 'a'.repeat(chunkSize - marker.length);
    const beforeText = await prose.innerText();
    await pasteInto(prose, payload);
    await page.waitForTimeout(40);
    const afterText = await prose.innerText();
    if (afterText !== beforeText) {
      admittedCount++;
      lastAdmittedText = afterText;
      assert.ok(afterText.includes(marker), `admitted paste ${i} must never be silently truncated`);
    } else {
      assert.ok(!afterText.includes(marker), 'rejected paste beyond recovery cap must not mutate ProseMirror');
      break;
    }
  }
  assert.ok(admittedCount >= 3 && admittedCount <= 4, `expected 3-4 admitted 120 KiB pastes before 512 KiB cap, got ${admittedCount}`);
  assert.equal(source, initialSource, 'canonical Markdown stays untouched');
  assert.ok(latestRetainedDraft?.attempt?.includes(`PASTE_${admittedCount}_`), 'host retains the latest admitted draft');
  assert.ok(!latestRetainedDraft?.attempt?.includes(`PASTE_${admittedCount + 1}_`));
  await page.locator('#editor-pane[data-recovery-state="retained"]').waitFor();

  // 3. Undo from the rejected-model boundary returns cleanly to the last valid accepted model.
  for (let i = 0; i < admittedCount; i++) {
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
  }
  await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText === 'Intro paragraph');
  assert.equal(await page.getByRole('button', { name: 'Load current text', exact: true }).isHidden(), true);

  // 4. Oversized opaque textarea input: within recovery cap is admitted; exceeding recovery cap is rejected without truncation.
  await page.getByRole('button', { name: 'Edit the source of this block' }).click();
  const opaqueBox = page.locator('#markdown-visual textarea');
  await opaqueBox.waitFor();
  const admittedOpaque = '~~~mermaid\n%% ' + 'M'.repeat(150 * 1024) + '\nflowchart TD\nA --> B\n~~~';
  await opaqueBox.fill(admittedOpaque);
  await page.locator('#editor-pane[data-recovery-state="retained"]').waitFor();
  assert.equal(await opaqueBox.inputValue(), admittedOpaque);
  assert.equal(source, initialSource);
  assert.ok(latestRetainedDraft?.attempt?.includes('opaqueBlock'));

  // Exceeding recovery cap restores prior admitted opaque value rather than adopting or silently truncating.
  const tooLargeOpaque = '~~~mermaid\n%% ' + 'Q'.repeat(MAX_VISUAL_RECOVERY + 1024) + '\n~~~';
  await opaqueBox.fill(tooLargeOpaque);
  await page.locator('#reader-status').getByText(/exceeds the Visual recovery limit/i).waitFor();
  assert.equal(await opaqueBox.inputValue(), admittedOpaque);
  await page.getByRole('button', { name: 'Load current text', exact: true }).click();

  // 5. Acknowledged edit + pending local edit + unrepresentable block + clipboard/delivery failure & non-destructive copy/openSource.
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Intro paragraph' }).click();
  await prose.press('End');
  await pasteInto(prose, ' ACKEDONE');
  await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText.includes('ACKEDONE'));
  assert.match(source, /Intro paragraph ACKEDONE/);

  holdEdit = true;
  holdDraftReceipt = true;
  await page.locator('#markdown-visual .visual-block td').first().click();
  await prose.locator('table').waitFor();
  await pasteInto(prose, ' PENDINGTWO');
  await page.locator('#editor-pane[data-recovery-state="awaiting"]').waitFor();
  assert.doesNotMatch(source, /PENDINGTWO/, 'pending edit is not yet acknowledged by host');

  // Release recovery receipt for pending edit -> state transitions to retained.
  holdDraftReceipt = false;
  await push({ type: 'editorDraftReceipt', session, sequence: latestRetainedDraft.sequence, retained: true });
  await page.locator('#editor-pane[data-recovery-state="retained"]').waitFor();

  // Now paste multiline cell -> unrepresentable while pending edit is still unacknowledged.
  await pasteInto(prose, '\nBROKENLINE');
  await page.getByRole('button', { name: 'Copy draft', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Open Source', exact: true }).waitFor();

  // Clipboard failure -> shows error, retains complete draft & attempt, emits NO discard.
  const discardBefore = posted.filter((m) => m.type === 'editorDiscardDraft').length;
  copyShouldFail = true;
  await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
  await page.getByText(/Could not copy draft to clipboard/i).waitFor();
  assert.equal(posted.filter((m) => m.type === 'editorDiscardDraft').length, discardBefore, 'failed copy must never emit discard');
  assert.equal(await page.getByRole('button', { name: 'Copy draft', exact: true }).isVisible(), true);

  // postMessage send failure on copy -> shows error, retains draft, emits NO discard.
  await page.evaluate(() => { window.__throwNextPost = true; });
  await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
  await page.getByText(/Could not copy draft to clipboard/i).waitFor();
  assert.equal(posted.filter((m) => m.type === 'editorDiscardDraft').length, discardBefore);

  // Successful copy -> preserves session, revision, complete local draft (ACKEDONE + PENDINGTWO), AND attemptedBlock (BROKENLINE), with NO automatic discard.
  copyShouldFail = false;
  await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
  await page.getByText('Draft copied to clipboard.', { exact: true }).waitFor();
  assert.equal(posted.filter((m) => m.type === 'editorDiscardDraft').length, discardBefore, 'successful copy must stay non-destructive');
  const copied = JSON.parse(copiedPayloads.at(-1));
  assert.equal(copied.session, session);
  assert.equal(copied.revision, revision);
  assert.match(copied.markdown, /Intro paragraph ACKEDONE/);
  assert.match(copied.markdown, /PENDINGTWO/);
  assert.equal(typeof copied.attemptedBlock.start, 'number');
  assert.equal(typeof copied.attemptedBlock.end, 'number');
  assert.match(JSON.stringify(copied.attemptedBlock.visualBlock), /BROKENLINE/);

  // Failed editorDraft delivery transitions recovery state to 'failed' without discarding local state.
  await page.evaluate(() => { window.__throwNextPost = true; });
  await pasteInto(prose, ' MORE');
  await page.locator('#editor-pane[data-recovery-state="failed"]').waitFor();
  await page.locator('#editor-recovery-status').getByText(/Could not confirm the recovery snapshot/i).waitFor();

  // Open Source stays non-destructive when inflight clears (no discard emitted).
  holdEdit = false;
  const inflightReq = posted.findLast((m) => m.type === 'editorEdit')?.request;
  await push(state({ request: inflightReq, accepted: false }));
  const editSourceBefore = posted.filter((m) => m.type === 'editSource').length;
  await page.getByRole('button', { name: 'Open Source', exact: true }).click();
  assert.equal(posted.filter((m) => m.type === 'editSource').length, editSourceBefore + 1);
  assert.equal(posted.filter((m) => m.type === 'editorDiscardDraft').length, discardBefore, 'Open Source must never discard recovery');
  assert.deepEqual(errors, []);
});

test('FIX 2: in-session Visual budgets bound 512-block appends, splits, 8192 lines, and over-budget opaque edits', { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = 'http://127.0.0.1:34913';
  const root = path.resolve(__dirname, '..');
  const nonce = 'budget-fixture';
  const session = 'f2d198a3-3f1d-4d0d-8e62-5e32b50aa021';
  let source = '';
  let revision = 0;
  let holdEdit = false;
  let heldEdit = null;
  const push = (payload) => page.evaluate((data) => window.sendHost(data), payload);
  const state = (extra = {}) => ({ type: 'editorState', session, revision, source, dirty: Boolean(revision), ...extra });
  const preview = () => ({
    type: 'render', editorAvailable: true, revision, html: '<h1>Budget</h1>', dir: 'ltr', headings: [],
    mode: 'auto', fontSize: 17, appearance: 'light', ui: languagePayload('en'),
  });
  await page.exposeFunction('hostMessage', async (message) => {
    if (message.type === 'ready') await push(preview());
    if (message.type === 'editorMode') await push(state({ mode: message.value }));
    if (message.type === 'editorEdit') {
      if (holdEdit) { heldEdit = message; return; }
      source = applyChange(source, message.change);
      revision++;
      await push(state({ request: message.request, accepted: true }));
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
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: shell({
        host: 'desktop', css: '/media/viewer.css', js: '/media/viewer.js',
        navigation: '/media/navigation.js', editor: '/dist/editor.js', nonce,
        csp: `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'`,
      }) });
    }
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ contentType: types[path.extname(url.pathname)], body: await fs.readFile(path.join(root, url.pathname.slice(1))) });
  });

  const raw = page.locator('#markdown-source');
  const prose = page.locator('.ProseMirror');

  // 1. Exactly 512 blocks: appending a 513th block and splitting a block are both rejected; DOM stays bounded.
  source = Array.from({ length: 512 }, (_, i) => `Block ${i}`).join('\n\n');
  await page.goto(origin);
  await page.locator('#content h1').waitFor();
  await page.locator('#visual-mode').click();
  await page.locator('#markdown-visual .visual-block').first().waitFor();
  assert.equal(await page.locator('#markdown-visual .visual-block').count(), 513, '512 real blocks + 1 append box');

  // Appending 513th block fails budget check and keeps canonical source at 512 blocks.
  const exact512 = source;
  await page.getByRole('button', { name: 'Add a block', exact: true }).click();
  await prose.waitFor();
  await page.keyboard.insertText('Overflow block');
  await page.getByText(/exceeds the Visual editing limit/i).waitFor();
  assert.equal(source, exact512);
  assert.equal(await page.locator('#markdown-visual .visual-block').count(), 513);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Load current text', exact: true }).waitFor({ state: 'hidden' });

  // Splitting block 0 when already at 512 blocks is rejected; ordinary in-block text edit succeeds.
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Block 0' }).click();
  await prose.press('End');
  await page.keyboard.insertText(' ok');
  await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText === 'Block 0 ok');
  assert.ok(source.startsWith('Block 0 ok\n\nBlock 1'));
  const beforeSplit = source;
  await prose.press('Enter');
  await page.keyboard.insertText('Second paragraph');
  await page.getByText(/exceeds the Visual editing limit/i).waitFor();
  assert.equal(source, beforeSplit);
  await page.getByRole('button', { name: 'Load current text', exact: true }).click();

  // 2. Crossing the 8,192 line-start budget inside an editable code block is rejected cleanly.
  //    8,190 newlines = 8,191 line starts (1 line shy of MAX_VISUAL_LINES = 8,192).
  source = '```text\n' + 'x\n'.repeat(8187) + 'end\n```\n';
  revision++;
  await push({ ...preview(), resetEditor: true });
  await page.locator('#visual-mode').click();
  await page.locator('#markdown-visual .visual-block pre').first().click();
  await prose.waitFor();
  const beforeLines = source;
  await prose.press('End');
  await prose.evaluate((element) => {
    const data = new DataTransfer();
    data.setData('text/plain', '\n1\n2\n3\n4\n5');
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.locator('#editor-pane .editor-status').first().getByText(/exceeds the Visual editing limit/i).waitFor();
  assert.equal(source, beforeLines);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Load current text', exact: true }).waitFor({ state: 'hidden' });

  // 3. Opaque block replaced with 530 small paragraphs + clicking another block before ack:
  //    never blanks the Visual pane, preserves 100% of Markdown, and transitions safely to Source.
  source = 'Alpha\n\n~~~mermaid\nflowchart TD\nA --> B\n~~~\n\nOmega';
  revision++;
  await push({ ...preview(), resetEditor: true });
  await page.locator('#visual-mode').click();
  await page.getByRole('button', { name: 'Edit the source of this block' }).click();
  const opaqueBox = page.locator('#markdown-visual textarea');
  await opaqueBox.waitFor();
  const manySmall = Array.from({ length: 530 }, (_, i) => `بند ${i}`).join('\n\n');
  holdEdit = true;
  heldEdit = null;
  await opaqueBox.fill(manySmall);
  while (!heldEdit) await new Promise((r) => setTimeout(r, 20));
  // Click another block while the over-budget opaque edit is in flight -> Visual pane must NOT become empty.
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Omega' }).click();
  assert.ok(await page.locator('#markdown-visual .visual-block').count() >= 3, 'Visual pane must never be cleared on over-budget switch');
  assert.ok(await page.locator('#markdown-visual .visual-block').count() <= 513, 'DOM block count must stay bounded');

  // Release ack -> complete Markdown acknowledged and transitions safely to Source editor with localized notice.
  holdEdit = false;
  source = applyChange(source, heldEdit.change);
  revision++;
  await push(state({ request: heldEdit.request, accepted: true }));
  await raw.waitFor();
  assert.equal(await page.locator('#markdown-visual').isVisible(), false);
  assert.equal(await raw.inputValue(), `Alpha\n\n${manySmall}\n\nOmega`);
  assert.equal(source, `Alpha\n\n${manySmall}\n\nOmega`);
  assert.deepEqual(errors, []);
});

test('FIX 3: lost edit and Save As acknowledgements recover via Retry synchronization without duplicates', { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = 'http://127.0.0.1:34914';
  const root = path.resolve(__dirname, '..');
  const nonce = 'sync-fixture';
  const session = '8d49c1a1-5c48-41fa-8fd6-f91fb63937e8';
  let source = '# Sync fixture\n\nHello\n';
  let revision = 0;
  let editCalls = 0;
  let saveAsCalls = 0;
  let syncCalls = 0;
  let editStillApplying = false;
  let saveAsStillPending = false;
  let lastAck = null;
  let lastSave = null;
  let staleSession = false;
  const push = (payload) => page.evaluate((data) => window.sendHost(data), payload);
  const state = (extra = {}) => ({ type: 'editorState', session, revision, source, dirty: Boolean(revision), ...extra });
  const preview = () => ({
    type: 'render', editorAvailable: true, revision, html: '<h1>Sync fixture</h1>', dir: 'ltr', headings: [],
    mode: 'auto', fontSize: 17, appearance: 'light', ui: languagePayload('en'),
  });
  await page.exposeFunction('hostMessage', async (message) => {
    if (message.type === 'ready') await push(preview());
    if (message.type === 'editorMode') await push(state({ mode: message.value }));
    if (message.type === 'editorEdit') {
      editCalls++;
      // Apply in host state when released, but deliberately drop the initial ack to test sync recovery.
      if (editStillApplying) {
        lastAck = { request: message.request, change: message.change, done: false };
        return;
      }
      source = applyChange(source, message.change);
      revision++;
      lastAck = { request: message.request, accepted: true, done: true };
      await push(state({ request: message.request, accepted: true }));
    }
    if (message.type === 'editorSaveAs') {
      saveAsCalls++;
      lastSave = { request: message.request, result: null };
      // Deliberately drop original editorSaveResult even after dialog closes.
    }
    if (message.type === 'editorSync') {
      syncCalls++;
      if (staleSession) {
        await push({ type: 'editorSyncStatus', session: message.session, state: 'stale' });
        return;
      }
      if (message.editRequest) {
        if (editStillApplying) {
          await push({ type: 'editorSyncStatus', session, editRequest: message.editRequest, state: 'pending' });
        } else if (lastAck?.done && lastAck.request === message.editRequest) {
          await push(state({ request: lastAck.request, accepted: lastAck.accepted }));
        } else {
          await push(state({ request: message.editRequest, accepted: false }));
        }
      }
      if (message.saveRequest) {
        if (saveAsStillPending) {
          await push({ type: 'editorSyncStatus', session, saveRequest: message.saveRequest, state: 'pending' });
        } else {
          const result = lastSave?.request === message.saveRequest && lastSave.result ? lastSave.result : 'stale';
          await push({ type: 'editorSaveResult', session, request: message.saveRequest, result });
        }
      }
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
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: shell({
        host: 'desktop', css: '/media/viewer.css', js: '/media/viewer.js',
        navigation: '/media/navigation.js', editor: '/dist/editor.js', nonce,
        csp: `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'`,
      }) });
    }
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ contentType: types[path.extname(url.pathname)], body: await fs.readFile(path.join(root, url.pathname.slice(1))) });
  });

  await page.goto(origin);
  await page.locator('#content h1').waitFor();
  await page.locator('#edit').click();
  const raw = page.locator('#markdown-source');
  await raw.waitFor();

  // 1. Edit sent while host applyEdit stays pending across the 5s editorSync, then final ack is dropped.
  editStillApplying = true;
  await raw.fill('# Sync fixture\n\nHello updated\n');
  const retryButton = page.getByRole('button', { name: 'Retry synchronization', exact: true });
  await retryButton.waitFor({ timeout: 8000 });
  assert.equal(editCalls, 1, 'sync must never resend editorEdit');
  assert.equal(await page.locator('#editor-pane').getAttribute('aria-busy'), 'true');
  assert.equal(await page.getByRole('button', { name: 'Copy draft', exact: true }).isVisible(), true);

  // Receiving an unrelated recovery draft receipt must NOT clear deliveryPending while an edit is outstanding.
  await push({ type: 'editorDraftReceipt', session, sequence: 1, retained: true });
  assert.equal(await retryButton.isVisible(), true, 'draft receipt must remain separate from edit ack');

  // Host finishes applying edit, stores lastAck, and drops the original ack message.
  source = applyChange(source, lastAck.change);
  revision++;
  lastAck = { request: lastAck.request, accepted: true, done: true };
  editStillApplying = false;

  // User clicks Retry synchronization -> recovers matching terminal ack without duplicate edit.
  await retryButton.click();
  await retryButton.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#editor-pane').getAttribute('aria-busy'), 'false');
  assert.equal(editCalls, 1, 'Retry synchronization must never duplicate editorEdit');

  // Verify editor is usable after recovery.
  await raw.fill('# Sync fixture\n\nHello updated again\n');
  await page.locator('#editor-pane[aria-busy="false"]').waitFor();
  assert.equal(source, '# Sync fixture\n\nHello updated again\n');
  assert.equal(editCalls, 2);

  // 2. Save As while native dialog is open across 5s sync -> pending -> dialog fails & ack dropped -> Retry recovers without duplicate Save As.
  saveAsStillPending = true;
  await page.getByRole('button', { name: 'Save As', exact: true }).click();
  await retryButton.waitFor({ timeout: 8000 });
  assert.equal(saveAsCalls, 1, 'sync must never duplicate Save As');
  assert.equal(await page.locator('#editor-pane').getAttribute('aria-busy'), 'true');

  // Native Save As finishes with 'failed' and original editorSaveResult is dropped.
  saveAsStillPending = false;
  lastSave.result = 'failed';
  await retryButton.click();
  await page.getByText('Could not save. The draft is still open.', { exact: true }).waitFor();
  await retryButton.waitFor({ state: 'hidden' });
  assert.equal(saveAsCalls, 1, 'Retry synchronization must never invoke a second Save As');
  assert.equal(await page.locator('#editor-pane').getAttribute('aria-busy'), 'false');

  // Stale save result (host has no matching completed save record) recovers via automatic sync without duplicate Save As.
  saveAsStillPending = false;
  await page.getByRole('button', { name: 'Save As', exact: true }).click();
  await page.getByText('The document changed before saving. Review the latest text and try again.', { exact: true }).waitFor({ timeout: 8000 });
  await retryButton.waitFor({ state: 'hidden' });
  assert.equal(saveAsCalls, 2, 'stale save sync must not trigger duplicate Save As');

  // 3. Stale-session reset clears busy lock while preserving unresolved draft for recovery.
  editStillApplying = true;
  staleSession = true;
  await raw.fill('# Sync fixture\n\nUnresolved stale draft\n');
  await page.getByRole('button', { name: 'Copy draft', exact: true }).waitFor({ timeout: 8000 });
  await page.locator('#editor-pane[aria-busy="false"]').waitFor();
  assert.match(await raw.inputValue(), /Unresolved stale draft/);
  assert.equal(await page.getByRole('button', { name: 'Load current text', exact: true }).isVisible(), true);
  assert.deepEqual(errors, []);
});

test('P1 concurrent native revision preserves unresolved Visual attempt, original Markdown/range, and recovery controls', { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = 'http://127.0.0.1:34915';
  const root = path.resolve(__dirname, '..');
  const nonce = 'concurrent-attempt-fixture';
  const session = 'c3b10248-96a1-4b5a-9b99-82f84a7c9e21';
  const originalSource = '# Concurrent doc\n\nUnrelated intro paragraph\n\n| ColA | ColB |\n| --- | --- |\n| one | two |\n';
  let source = originalSource;
  let revision = 3;
  let hostDraft = null;
  let copiedPayloads = [];
  let posted = [];
  const push = (payload) => page.evaluate((data) => window.sendHost(data), payload);
  const state = (extra = {}) => ({ type: 'editorState', session, revision, source, dirty: false, ...extra });
  const preview = () => ({
    type: 'render', editorAvailable: true, revision, html: '<h1>Concurrent doc</h1>', dir: 'ltr', headings: [],
    mode: 'auto', fontSize: 17, appearance: 'light', ui: languagePayload('en'),
  });
  await page.exposeFunction('hostMessage', async (message) => {
    posted.push(message);
    if (message.type === 'ready') await push(preview());
    if (message.type === 'editorMode') await push(state({ mode: message.value }));
    if (message.type === 'editorDraft') {
      hostDraft = message;
      await push({ type: 'editorDraftReceipt', session, sequence: message.sequence, retained: true });
    }
    if (message.type === 'editorDiscardDraft') {
      hostDraft = null;
    }
    if (message.type === 'editorEdit') {
      assert.equal(message.revision, revision);
      source = applyChange(source, message.change);
      revision++;
      await push(state({ request: message.request, accepted: true }));
    }
    if (message.type === 'editorCopyDraft') {
      copiedPayloads.push(message.value);
      await push({ type: 'editorCopyResult', session, request: message.request, ok: true });
    }
  });
  await page.addInitScript(() => {
    window.MdReaderHost = {
      isDesktop: false,
      postMessage: window.hostMessage,
      onMessage: (listener) => { window.sendHost = listener; },
      getState: () => ({}),
      setState: () => {},
    };
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: shell({
        host: 'vscode', css: '/media/viewer.css', js: '/media/viewer.js',
        navigation: '/media/navigation.js', editor: '/dist/editor.js', nonce,
        csp: `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'`,
      }) });
    }
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ contentType: types[path.extname(url.pathname)], body: await fs.readFile(path.join(root, url.pathname.slice(1))) });
  });

  await page.goto(origin);
  await page.locator('#content h1').waitFor();
  await page.locator('#visual-mode').click();
  await page.locator('#markdown-visual .visual-block td').first().click();
  const prose = page.locator('.ProseMirror');
  await prose.locator('table').waitFor();

  const marker = 'CONCURRENTATTEMPT9182';
  await prose.evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, `lineA\n${marker}`);
  await page.locator('#editor-pane[data-recovery-state="retained"]').waitFor();
  assert.ok(hostDraft?.attempt, 'host must retain initial attempt');
  const initialAttempt = JSON.parse(hostDraft.attempt);
  assert.equal(originalSource.slice(initialAttempt.start, initialAttempt.end), initialAttempt.source);
  assert.equal(hostDraft.revision, 3);

  // Concurrent native edit inserts content BEFORE the table and advances revision.
  const newerNative = 'Inserted before table\n\n' + originalSource;
  source = newerNative;
  revision = 4;
  await push(state());
  await page.locator('#editor-pane .editor-status').first().getByText(/changed in another editor/i).waitFor();

  // Original attempted edit stays live in Visual, recovery actions stay visible, and Copy draft preserves original Markdown, range, and base revision.
  assert.equal(await page.locator('#markdown-visual').isVisible(), true);
  assert.ok((await prose.innerText()).includes(marker));
  assert.equal(await page.getByRole('button', { name: 'Copy draft', exact: true }).isVisible(), true);
  assert.equal(await page.getByRole('button', { name: 'Open Source', exact: true }).isVisible(), true);
  assert.equal(await page.getByRole('button', { name: 'Load current text', exact: true }).isVisible(), true);

  await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
  await page.getByText('Draft copied to clipboard.', { exact: true }).waitFor();
  const copied = JSON.parse(copiedPayloads.at(-1));
  assert.equal(copied.session, session);
  assert.equal(copied.revision, 3, 'recovery payload must preserve original base revision');
  assert.equal(copied.markdown, originalSource, 'recovery payload must preserve original matching Markdown');
  assert.equal(copied.attemptedBlock.start, initialAttempt.start);
  assert.equal(copied.attemptedBlock.end, initialAttempt.end);
  assert.equal(copied.markdown.slice(copied.attemptedBlock.start, copied.attemptedBlock.end), copied.attemptedBlock.source);
  assert.match(JSON.stringify(copied.attemptedBlock.visualBlock), new RegExp(marker));

  // Selecting/editing an unrelated Visual block must NOT switch blocks or discard the unresolved attempt.
  const draftMessagesBefore = posted.filter((m) => m.type === 'editorDraft').length;
  const discardBefore = posted.filter((m) => m.type === 'editorDiscardDraft').length;
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Unrelated intro paragraph' }).click();
  await page.waitForTimeout(80);
  assert.ok((await prose.innerText()).includes(marker), 'unrelated block click must keep attempted cell active');
  assert.equal(posted.filter((m) => m.type === 'editorDraft').length, draftMessagesBefore);
  assert.equal(posted.filter((m) => m.type === 'editorDiscardDraft').length, discardBefore);
  assert.ok(hostDraft?.attempt?.includes(marker), 'host recovery must remain intact');

  // An external revision exceeding the Visual budget must NOT auto-fallback or hide unresolved recovery controls.
  const editSourceBefore = posted.filter((m) => m.type === 'editSource').length;
  source = Array.from({ length: 530 }, (_, i) => `Over budget block ${i}`).join('\n\n');
  revision = 5;
  await push(state());
  await page.waitForTimeout(80);
  assert.equal(await page.locator('#markdown-visual').isVisible(), true, 'Visual pane must not auto-hide unresolved attempt');
  assert.equal(posted.filter((m) => m.type === 'editSource').length, editSourceBefore, 'must not trigger automatic Source fallback');
  assert.equal(await page.getByRole('button', { name: 'Copy draft', exact: true }).isVisible(), true);
  await page.getByRole('button', { name: 'Copy draft', exact: true }).click();
  const copiedAfterOverBudget = JSON.parse(copiedPayloads.at(-1));
  assert.equal(copiedAfterOverBudget.revision, 3);
  assert.equal(copiedAfterOverBudget.markdown, originalSource);
  assert.match(JSON.stringify(copiedAfterOverBudget.attemptedBlock.visualBlock), new RegExp(marker));

  // Restore newer native doc within Visual budget, explicitly discard via Load current text, and verify ordinary editing resumes cleanly.
  source = newerNative;
  revision = 6;
  await push(state());
  await page.getByRole('button', { name: 'Load current text', exact: true }).click();
  assert.equal(posted.filter((m) => m.type === 'editorDiscardDraft').length, discardBefore + 1);
  assert.equal(hostDraft, null);
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Inserted before table' }).click();
  await prose.waitFor();
  await prose.press('End');
  await page.keyboard.insertText(' edited');
  await page.waitForFunction(() => document.querySelector('.ProseMirror')?.innerText.includes('Inserted before table edited'));
  assert.match(source, /^Inserted before table edited\n\n/);
  assert.deepEqual(errors, []);
});

test('Visual-session cross-block Undo/Redo, grouping, opaque/table/append/delete, conflicts, sync, and accessibility', { timeout: 90_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = 'http://127.0.0.1:34916';
  const root = path.resolve(__dirname, '..');
  const nonce = 'visual-history-fixture';
  const session = '4f3d5d1a-b9a8-4f63-91f7-62c229ab4501';
  const untouchedHeader = [
    '---\ntitle: "تاریخچه"\n---',
    '> [!NOTE]\n> Keep alert spacing ',
    'Math $E=mc^2$ and footnote[^fn].\n\n[^fn]: preserved',
  ].join('\n\n');
  const initialDoc = [
    untouchedHeader,
    'Block A فارسی کلید\u200cواژه',
    'Block B English text',
    '| Col1 | Col2 |\n| --- | --- |\n| one | two |',
    '~~~mermaid\nflowchart TD\n  A --> B\n~~~',
  ].join('\n\n') + '\n';

  let source = initialDoc;
  let revision = 0;
  let holdEdit = false;
  let heldEdit = null;
  let editStillPending = false;
  let lastAck = null;
  let saveOutcome = 'saved';
  let holdSave = false;
  let heldSave = null;
  let saved = '';
  const push = (payload) => page.evaluate((data) => window.sendHost(data), payload);
  const state = (extra = {}) => ({ type: 'editorState', session, revision, source, dirty: Boolean(revision), ...extra });
  const preview = (extra = {}) => ({
    type: 'render', editorAvailable: true, revision, ...render(source), mode: 'auto', fontSize: 17,
    appearance: 'light', ui: languagePayload('en'), ...extra,
  });

  await page.exposeFunction('hostMessage', async (message) => {
    if (message.type === 'ready') await push(preview());
    if (message.type === 'editorMode') await push(state({ mode: message.value }));
    if (message.type === 'editorEdit') {
      assert.equal(applicableChange(source, message.change), true);
      if (holdEdit) { heldEdit = message; return; }
      assert.equal(message.revision, revision);
      source = applyChange(source, message.change);
      revision++;
      lastAck = { request: message.request, accepted: true };
      if (editStillPending) return;
      await push(state({ request: message.request, accepted: true }));
      await push(preview());
    }
    if (message.type === 'editorSync') {
      if (message.editRequest) {
        if (editStillPending) {
          await push({ type: 'editorSyncStatus', session, editRequest: message.editRequest, state: 'pending' });
        } else if (lastAck?.request === message.editRequest) {
          await push(state({ request: lastAck.request, accepted: lastAck.accepted }));
        }
      }
    }
    if (message.type === 'editorSave') {
      if (holdSave) { heldSave = message; return; }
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
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: shell({
        host: 'desktop', css: '/media/viewer.css', js: '/media/viewer.js',
        navigation: '/media/navigation.js', editor: '/dist/editor.js', nonce,
        csp: `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'`,
      }) });
    }
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ contentType: types[path.extname(url.pathname)], body: await fs.readFile(path.join(root, url.pathname.slice(1))) });
  });

  const undoBtn = page.getByRole('button', { name: 'Undo', exact: true });
  const redoBtn = page.getByRole('button', { name: 'Redo', exact: true });
  const prose = page.locator('.ProseMirror');
  const waitIdle = () => page.locator('#editor-pane[aria-busy="false"]').waitFor();
  const pasteInto = (locator, text) => locator.evaluate((element, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);

  await page.goto(origin);
  await page.locator('#content table').waitFor();
  await page.locator('#visual-mode').click();
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Block A' }).waitFor();
  assert.equal(await undoBtn.isDisabled(), true, 'Undo starts disabled');
  assert.equal(await redoBtn.isDisabled(), true, 'Redo starts disabled');
  assert.match(await undoBtn.getAttribute('title'), /Ctrl\+Z|Cmd\+Z/);
  assert.match(await redoBtn.getAttribute('title'), /Ctrl\+Y|Cmd\+Shift\+Z/);

  // 1. Edit block A (mixed RTL/LTR + ZWNJ), edit block B, undo B then A, redo A then B.
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Block A' }).click();
  await prose.waitFor();
  await prose.press('End');
  await page.keyboard.insertText(' می\u200cنویسم');
  await waitIdle();
  const afterA = source;
  assert.ok(afterA.startsWith(untouchedHeader));
  assert.match(afterA, /Block A فارسی کلید\u200cواژه می\u200cنویسم/);

  await page.locator('#markdown-visual .visual-block p', { hasText: 'Block B' }).click();
  await prose.getByText('Block B').waitFor();
  await prose.press('End');
  await page.keyboard.insertText(' updated');
  await waitIdle();
  const afterB = source;
  assert.match(afterB, /Block B English text updated/);

  // Undo B via toolbar -> restores Block B while keeping Block A edit.
  await undoBtn.click();
  await waitIdle();
  assert.equal(source, afterA);
  assert.equal(await redoBtn.isDisabled(), false);

  // Undo A via Visual-focused Ctrl+Z shortcut -> restores exact initialDoc.
  await prose.press('Control+z');
  await waitIdle();
  assert.equal(source, initialDoc);
  assert.equal(await undoBtn.isDisabled(), true);

  // Redo A via Ctrl+Y, then Redo B via Ctrl+Shift+Z.
  await prose.press('Control+y');
  await waitIdle();
  assert.equal(source, afterA);
  await prose.press('Control+Shift+z');
  await waitIdle();
  assert.equal(source, afterB);
  assert.equal(await redoBtn.isDisabled(), true);

  // 2. New edit after undo clears Redo; formatting & paste create separate groups; IME is one atomic group.
  await undoBtn.click();
  await waitIdle();
  assert.equal(source, afterA);
  assert.equal(await redoBtn.isDisabled(), false);
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Block B' }).click();
  await prose.press('Control+a');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await waitIdle();
  assert.equal(await redoBtn.isDisabled(), true, 'new accepted edit after undo clears redo');
  assert.equal(await page.getByRole('button', { name: 'Bold', exact: true }).getAttribute('aria-pressed'), 'true');
  const afterBold = source;
  assert.match(afterBold, /\*\*Block B English text\*\*/);

  // Paste creates a separate group from Bold.
  await prose.press('End');
  await pasteInto(prose, ' pasted');
  await waitIdle();
  assert.match(source, /pasted/);
  await undoBtn.click();
  await waitIdle();
  assert.equal(source, afterBold);

  // IME composition disables Undo while composing and commits as one atomic group on compositionend.
  await prose.dispatchEvent('compositionstart');
  assert.equal(await undoBtn.isDisabled(), true, 'Undo disabled during IME composition');
  await prose.evaluate((el) => {
    const p = el.querySelector('p');
    if (p) p.append(document.createTextNode(' سلام'));
  });
  await prose.dispatchEvent('compositionend');
  await page.waitForTimeout(80);
  await waitIdle();
  assert.match(source, /سلام/);
  await undoBtn.click();
  await waitIdle();
  assert.equal(source, afterBold);

  // 3. Table edit, opaque Mermaid edit, append block, and delete block all undo/redo cleanly across blocks.
  await page.locator('#markdown-visual .visual-block td').first().click();
  await prose.locator('table').waitFor();
  const beforeTable = source;
  await page.getByRole('button', { name: 'Add column', exact: true }).click();
  await waitIdle();
  assert.notEqual(source, beforeTable);

  await page.getByRole('button', { name: 'Edit the source of this block' }).last().click();
  const opaqueBox = page.locator('#markdown-visual textarea');
  await opaqueBox.waitFor();
  const beforeOpaque = source;
  await opaqueBox.fill('~~~mermaid\nflowchart TD\n  A --> C\n~~~');
  await waitIdle();
  assert.match(source, /A --> C/);

  await page.getByRole('button', { name: 'Add a block', exact: true }).click();
  await prose.waitFor();
  const beforeAppend = source;
  await page.keyboard.insertText('Appended فارسی');
  await waitIdle();
  assert.match(source, /Appended فارسی/);

  // Delete Block A completely
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Block A' }).click();
  await prose.press('Control+a');
  const beforeDelete = source;
  await prose.press('Backspace');
  await waitIdle();
  assert.doesNotMatch(source, /Block A/);

  // Undo delete -> undo append -> undo opaque -> undo table (back to afterBold)
  await undoBtn.click();
  await waitIdle();
  assert.equal(source, beforeDelete);

  await undoBtn.click();
  await waitIdle();
  assert.equal(source, beforeAppend);

  // Non-Latin Persian layout Ctrl+Z (key='ظ', code='KeyZ') works in Visual!
  await page.locator('#markdown-visual').dispatchEvent('keydown', { key: 'ظ', code: 'KeyZ', ctrlKey: true, bubbles: true, cancelable: true });
  await waitIdle();
  assert.equal(source, beforeOpaque);

  await undoBtn.click();
  await waitIdle();
  assert.equal(source, beforeTable);

  // Redo table + opaque
  await redoBtn.click();
  await waitIdle();
  assert.equal(source, beforeOpaque);
  await redoBtn.click();
  await waitIdle();
  assert.equal(source, beforeAppend);
  assert.ok(source.startsWith(untouchedHeader));

  // 4. Rejected unrepresentable model edit uses local ProseMirror recovery WITHOUT double-undoing accepted history!
  await page.locator('#markdown-visual .visual-block td').first().click();
  await prose.locator('table').waitFor();
  const acceptedBeforeRejected = source;
  await pasteInto(prose, '\nBADMULTILINE');
  await page.getByRole('button', { name: 'Load current text', exact: true }).waitFor();
  assert.equal(source, acceptedBeforeRejected);
  assert.equal(await undoBtn.isDisabled(), false, 'Undo stays enabled to recover rejected model');
  assert.equal(await redoBtn.isDisabled(), true, 'Redo disabled while blocked');
  // First Undo recovers ONLY the rejected paste (accepted source unchanged!).
  await undoBtn.click();
  await page.getByRole('button', { name: 'Load current text', exact: true }).waitFor({ state: 'hidden' });
  assert.equal(source, acceptedBeforeRejected, 'local recovery undo must NOT double-undo accepted history');
  // Second Undo now undoes the prior accepted edit (opaque Mermaid change)!
  await undoBtn.click();
  await waitIdle();
  assert.equal(source, beforeOpaque);

  // 5. Save & Save failure preserve history; Undo disabled while inflight, saving, or frozen.
  saveOutcome = 'failed';
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByText('Could not save. The draft is still open.', { exact: true }).waitFor();
  assert.equal(await undoBtn.isDisabled(), false, 'failed save must keep Visual history');

  saveOutcome = 'saved';
  holdSave = true;
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await undoBtn.isDisabled(), true, 'Undo disabled while saving');
  holdSave = false;
  saved = source;
  await push(state({ dirty: false }));
  await push({ type: 'editorSaveResult', session, request: heldSave.request, result: 'saved' });
  await page.getByText('Markdown saved.', { exact: true }).waitFor();
  assert.equal(saved, source);
  assert.equal(await undoBtn.isDisabled(), false);

  // Frozen flush disables Undo until unfrozen
  await push({ type: 'editorFlush', token: 77 });
  assert.equal(await undoBtn.isDisabled(), true, 'Undo disabled while frozen');
  await push({ type: 'editorUnfreeze' });
  assert.equal(await undoBtn.isDisabled(), false);

  // Held edit ACK disables Undo until ACK confirms; lost ACK commits only after sync confirms!
  editStillPending = true;
  const sourceBeforeDrop = source;
  await undoBtn.click();
  assert.equal(await undoBtn.isDisabled(), true, 'Undo disabled while awaiting edit ACK');
  await page.getByRole('button', { name: 'Retry synchronization', exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await undoBtn.isDisabled(), true, 'Undo remains disabled while ACK is lost/pending');
  editStillPending = false;
  await page.getByRole('button', { name: 'Retry synchronization', exact: true }).click();
  await waitIdle();
  assert.notEqual(source, sourceBeforeDrop, 'Undo completed only after sync confirmed ACK');

  // 6. External/native source edit invalidates incompatible Visual history.
  assert.equal(await redoBtn.isDisabled(), false);
  source = source + '\nExternal native line\n';
  revision++;
  await push(state());
  await waitIdle();
  assert.equal(await undoBtn.isDisabled(), true, 'external edit must invalidate Visual undo history');
  assert.equal(await redoBtn.isDisabled(), true, 'external edit must invalidate Visual redo history');

  // 7. Accessibility audit (WCAG 2.1 AA) in Visual mode (light & dark themes, toolbar + active ProseMirror + Link modal).
  for (const theme of ['light', 'dark']) {
    await push({ type: 'settings', mode: 'auto', fontSize: 17, appearance: theme, ui: languagePayload('en') });
    await page.locator(`body[data-appearance="${theme}"]`).waitFor();
    await page.locator('#markdown-visual .visual-block p').first().click();
    await prose.waitFor();
    const scan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    assert.deepEqual(scan.violations.map(({ id, nodes }) => ({ id, nodes: nodes.map((n) => n.target) })), []);
  }
  await page.getByRole('button', { name: 'Link', exact: true }).click();
  const modal = page.locator('#markdown-visual dialog[open]');
  await modal.waitFor();
  assert.equal(await modal.getAttribute('aria-labelledby'), 'visual-dialog-title');
  const modalScan = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  assert.deepEqual(modalScan.violations.map(({ id }) => id), []);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  // 8. Navigation / second document session reset clears history cleanly.
  await page.locator('#markdown-visual .visual-block p').first().click();
  await prose.press('End');
  await page.keyboard.insertText(' doc1');
  await waitIdle();
  assert.equal(await undoBtn.isDisabled(), false);

  source = '# Second document\n\nFresh paragraph\n';
  revision++;
  await push({ ...preview(), resetEditor: true });
  await page.locator('#visual-mode').click();
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Fresh paragraph' }).waitFor();
  assert.equal(await undoBtn.isDisabled(), true, 'session reset must clear Visual history');
  assert.equal(await redoBtn.isDisabled(), true);
  assert.deepEqual(errors, []);
});

test('VS Code Visual menu history state publishes only on real changes and routes cross-block editorIntent undo/redo', { timeout: 60_000 }, async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE || undefined, args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const origin = 'http://127.0.0.1:34916';
  const root = path.resolve(__dirname, '..');
  const nonce = 'menu-fixture';
  const session = 'c3b1e5a1-7a99-4d30-9f4e-77d6b1801234';
  let source = '# Menu test\n\nFirst block\n\nSecond block\n';
  let revision = 0;
  let holdEdit = false;
  let heldEdit = null;
  const historyStates = [];
  const push = (payload) => page.evaluate((data) => window.sendHost(data), payload);
  const state = (extra = {}) => ({ type: 'editorState', session, revision, source, dirty: Boolean(revision), ...extra });
  const preview = () => ({
    type: 'render', editorAvailable: true, revision, html: '<h1>Menu test</h1>', dir: 'ltr', headings: [],
    mode: 'auto', fontSize: 17, appearance: 'light', ui: languagePayload('en'),
  });
  await page.exposeFunction('hostMessage', async (message) => {
    if (message.type === 'ready') await push(preview());
    if (message.type === 'editorMode') await push(state({ mode: message.value }));
    if (message.type === 'editorHistoryState') historyStates.push({ active: message.active, canUndo: message.canUndo, canRedo: message.canRedo });
    if (message.type === 'editorDraft') {
      await push({ type: 'editorDraftReceipt', session, sequence: message.sequence, retained: true });
    }
    if (message.type === 'editorEdit') {
      if (holdEdit) { heldEdit = message; return; }
      source = applyChange(source, message.change);
      revision++;
      await push(state({ request: message.request, accepted: true }));
    }
  });
  await page.addInitScript(() => {
    window.MdReaderHost = {
      isDesktop: false,
      postMessage: window.hostMessage,
      onMessage: (listener) => { window.sendHost = listener; },
      getState: () => ({}),
      setState: () => {},
    };
  });
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') {
      return route.fulfill({ contentType: 'text/html', body: shell({
        host: 'vscode', css: '/media/viewer.css', js: '/media/viewer.js',
        navigation: '/media/navigation.js', editor: '/dist/editor.js', nonce,
        csp: `default-src 'none'; script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'`,
      }) });
    }
    const types = { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
    return route.fulfill({ contentType: types[path.extname(url.pathname)], body: await fs.readFile(path.join(root, url.pathname.slice(1))) });
  });

  await page.goto(origin);
  await page.locator('#content h1').waitFor();
  await page.locator('#visual-mode').click();
  await page.locator('#markdown-visual .visual-block p', { hasText: 'First block' }).waitFor();
  assert.deepEqual(historyStates.at(-1), { active: true, canUndo: false, canRedo: false });

  // Edit held before host ack must NOT report canUndo=true prematurely.
  holdEdit = true;
  await page.locator('#markdown-visual .visual-block p', { hasText: 'First block' }).click();
  const prose = page.locator('.ProseMirror');
  await prose.press('End');
  await page.keyboard.insertText(' one');
  while (!heldEdit) await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(historyStates.at(-1), { active: true, canUndo: false, canRedo: false });

  // Host ack transitions canUndo to true.
  holdEdit = false;
  source = applyChange(source, heldEdit.change);
  revision++;
  await push(state({ request: heldEdit.request, accepted: true }));
  await page.locator('#editor-pane[aria-busy="false"]').waitFor();
  assert.deepEqual(historyStates.at(-1), { active: true, canUndo: true, canRedo: false });

  // Typing multiple characters when canUndo is already true must NOT emit per-keystroke state churn.
  const countBeforeTyping = historyStates.length;
  for (const ch of ['a', 'b', 'c', 'd']) {
    await page.keyboard.insertText(ch);
    await page.locator('#editor-pane[aria-busy="false"]').waitFor();
  }
  assert.equal(historyStates.length, countBeforeTyping, 'repeated keystrokes must not spam editorHistoryState');

  // Edit a second block and invoke cross-block Undo/Redo via host editorIntent (even when toolbar has focus).
  const afterFirst = source;
  await page.locator('#markdown-visual .visual-block p', { hasText: 'Second block' }).click();
  await prose.press('End');
  await page.keyboard.insertText(' two');
  await page.locator('#editor-pane[aria-busy="false"]').waitFor();
  const afterSecond = source;
  await page.locator('#visual-mode').focus();
  await push({ type: 'editorIntent', action: 'editorUndo' });
  await page.locator('#editor-pane[aria-busy="false"]').waitFor();
  assert.equal(source, afterFirst);
  assert.deepEqual(historyStates.at(-1), { active: true, canUndo: true, canRedo: true });

  await push({ type: 'editorIntent', action: 'editorRedo' });
  await page.locator('#editor-pane[aria-busy="false"]').waitFor();
  assert.equal(source, afterSecond);
  assert.deepEqual(historyStates.at(-1), { active: true, canUndo: true, canRedo: false });

  // Leaving Visual mode for Reader mode immediately publishes active=false, canUndo=false, canRedo=false.
  await page.locator('#read-mode').click();
  await page.locator('#editor-pane').waitFor({ state: 'hidden' });
  assert.deepEqual(historyStates.at(-1), { active: false, canUndo: false, canRedo: false });
  assert.deepEqual(errors, []);
});
