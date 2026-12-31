'use strict';
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('@playwright/test');
const { version } = require('../../package.json');

const VIEW_TYPE = 'mdReaderRtl.viewer';
const ROOT = path.join(__dirname, '..', '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, label, timeout = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => {
    const view = tab.input instanceof vscode.TabInputCustom ? tab.input.viewType : tab.input.constructor.name;
    return (tab.isActive ? '*' : '') + tab.label + ' (' + view + ')';
  }));
  throw new Error('Timed out waiting for ' + label + '. Open tabs: ' + tabs.join(', '));
}

function activeInput() {
  return vscode.window.tabGroups.activeTabGroup.activeTab?.input;
}

function readerActive() {
  const tab = activeInput();
  return tab instanceof vscode.TabInputCustom && tab.viewType === VIEW_TYPE;
}

function sourceBesideReader(uri) {
  const groups = vscode.window.tabGroups.all;
  return groups.some((group) => group.tabs.some((tab) =>
    tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri.toString()
  ) && groups.some((other) => other !== group && other.tabs.some((tab) =>
    tab.input instanceof vscode.TabInputCustom && tab.input.viewType === VIEW_TYPE &&
    tab.input.uri.toString() === uri.toString()
  )));
}

function readerHasReplacedText() {
  return readerActive() && vscode.window.tabGroups.activeTabGroup.tabs.every((tab) =>
    !(tab.input instanceof vscode.TabInputText));
}

async function closeTabs() {
  const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs);
  if (tabs.length) await vscode.window.tabGroups.close(tabs);
  await until(() => vscode.window.tabGroups.all.every((group) => !group.tabs.length), 'all editor tabs to close');
}

async function findWebview(browser, text) {
  return until(async () => {
    for (const page of browser.contexts().flatMap((context) => context.pages())) {
      for (const frame of page.frames()) {
        const heading = frame.locator('#content h1').filter({ hasText: text });
        if (await heading.isVisible().catch(() => false)) return frame;
      }
    }
    return null;
  }, 'webview containing ' + text);
}

async function run() {
  const workspace = process.env.MD_READER_TEST_WORKSPACE;
  assert.ok(workspace, 'Run via npm run test:integration');
  const file = vscode.Uri.file(path.join(workspace, 'نمونه.md'));
  const target = vscode.Uri.file(path.join(workspace, 'دومین صفحه.md'));
  const asset = 'تصویر آزمایشی.png';
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=';
  fs.writeFileSync(path.join(workspace, asset), Buffer.from(pixel, 'base64'));
  const preview = fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'preview.md'), 'utf8');
  fs.writeFileSync(file.fsPath, preview + '\n[Linked section](<' + path.basename(target.fsPath) + '#هدف>)\n\n![Local image](<' + asset + '>)\n\n![Missing image](missing.png)\n');
  fs.writeFileSync(target.fsPath, '# Second document\n\n' + 'English content\n\n'.repeat(25) + '## هدف\n\nTarget content');
  const extension = vscode.extensions.getExtension('HamedSanaei.md-reader-rtl-hs');
  assert.ok(extension, 'the independent extension is available');
  assert.equal(extension.packageJSON.version, version);
  assert.equal(extension.packageJSON.displayName, 'Md Reader RTL');
  if (process.env.MD_READER_TEST_PACKAGED) {
    assert.notEqual(extension.extensionPath, ROOT, 'the installed package is used');
    if (process.env.MD_READER_UPSTREAM_VSIX) {
      assert.ok(vscode.extensions.getExtension('HiTLandCo.md-reader-rtl'));
      console.log('The independently branded VSIX and upstream extension are installed side by side.');
    }
  }
  const api = await extension.activate();
  assert.equal(api.isRendererLoaded(), false, 'renderer stays unloaded until a document actually renders');
  const browser = await chromium.connectOverCDP('http://127.0.0.1:' + process.env.MD_READER_TEST_CDP_PORT, { timeout: 15_000 });
  try {
    for (const context of browser.contexts()) {
      await context.addInitScript(() => {
        Object.defineProperty(window, 'acquireVsCodeApi', {
          configurable: true,
          set(acquire) {
            Object.defineProperty(window, 'acquireVsCodeApi', {
              configurable: true,
              value: (...args) => {
                const api = acquire(...args);
                window.__readerPost = api.postMessage;
                window.addEventListener('message', (event) => {
                  if (event.data?.type === 'editorDraftReceipt') window.__lastDraftReceipt = event.data;
                });
                return { ...api, postMessage(message, ...options) {
                  if (message.type === 'fileTree') window.__readerLastTree = message;
                  if (message.type === 'editorDraft') window.__lastDraftSequence = message.sequence;
                  if (message.type === 'editorEdit' && window.__onlyFirstVisualEdit) {
                    window.__visualEditCount = (window.__visualEditCount || 0) + 1;
                    if (window.__visualEditCount > 1) return;
                  }
                  if (message.type === 'editorEdit' && window.__holdVisualEdit) {
                    window.__heldVisualEdit = message;
                    return;
                  }
                  return api.postMessage(message, ...options);
                } };
              },
            });
          },
        });
      });
    }
    await vscode.commands.executeCommand('vscode.open', file);
    await until(readerHasReplacedText, 'automatic reader to replace the text tab');
    const frame = await findWebview(browser, 'راهنمای استقرار');
    assert.equal(api.isRendererLoaded(), true, 'renderer loads on first document render');
    await frame.locator('.diagram img').first().waitFor({ state: 'visible', timeout: 40_000 });
    assert.equal(await frame.locator('#zoom-indicator').isHidden(), true, 'zoom indicator starts hidden in VS Code webview');
    await frame.locator('#fontUp').click();
    await frame.locator('#zoom-indicator').waitFor({ state: 'visible' });
    assert.equal(await frame.locator('#zoom-indicator').textContent(), '106%');
    await frame.locator('#fontDown').click();
    await until(async () => await frame.locator('#zoom-indicator').textContent() === '100%', 'zoom indicator returns to 100%');
    assert.ok(await frame.locator('.diagram img').first().evaluate((element) => element.decode().then(() => element.naturalWidth > 0)));
    assert.ok(await frame.locator('.katex').first().isVisible());
    assert.ok(await frame.getByAltText('Local image').evaluate((image) => image.decode().then(() => image.naturalWidth)));
    assert.ok(await frame.getByRole('img', { name: /Missing image/ }).isVisible());
    const first = api.getLastRender();
    assert.equal(first.dir, 'rtl');
    assert.match(first.html, /<h1[^>]*dir="rtl"/);
    assert.match(first.html, /<p dir="ltr">Run the service/);
    await frame.getByRole('button', { name: 'Outline', exact: true }).click();
    await frame.getByRole('navigation', { name: 'Document outline' }).getByText('جریان درخواست').click();
    assert.equal(await frame.locator('a[aria-current="location"]').textContent(), 'جریان درخواست');
    if (await frame.getByRole('button', { name: 'Outline', exact: true }).getAttribute('aria-expanded') === 'true') {
      await frame.getByRole('button', { name: 'Close outline' }).click();
    }
    await frame.getByRole('button', { name: 'Find', exact: true }).click();
    await frame.getByRole('searchbox').fill('درخواست');
    await until(async () => /\d/.test(await frame.locator('#search-count').textContent()), 'Persian search results');
    await frame.getByRole('button', { name: 'Close search' }).click();

    const themes = vscode.workspace.getConfiguration('workbench');
    await themes.update('colorTheme', 'Default High Contrast', vscode.ConfigurationTarget.Global);
    await frame.locator('body.vscode-high-contrast').waitFor();
    assert.notEqual(await frame.locator('body').evaluate((body) => getComputedStyle(body).color),
      await frame.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor));
    await themes.update('colorTheme', 'Default High Contrast Light', vscode.ConfigurationTarget.Global);
    await frame.locator('body.vscode-high-contrast-light').waitFor();
    await themes.update('colorTheme', 'Visual Studio Dark', vscode.ConfigurationTarget.Global);
    await frame.locator('body.vscode-dark').waitFor();
    const printDiagrams = await frame.evaluate(() => window.MdReaderDiagrams.exportAll(document.getElementById('content')));
    assert.equal(printDiagrams.length, 1);
    assert.match(printDiagrams[0].payload, /^data:image\/svg\+xml;base64,/);

    if (process.env.MD_READER_CAPTURE) {
      const screenshotDir = path.join(ROOT, 'media', 'screenshots');
      fs.mkdirSync(screenshotDir, { recursive: true });
      const page = frame.page();
      const session = await page.context().newCDPSession(page);
      await session.send('Emulation.setDeviceMetricsOverride', { width: 1150, height: 920, deviceScaleFactor: 1, mobile: false });
      for (const mode of ['light', 'dark']) {
        await frame.locator('#appearance').selectOption(mode);
        await until(async () => await frame.locator('body').getAttribute('data-appearance') === mode, mode + ' appearance');
        await frame.locator('#content h1').evaluate((node) => node.scrollIntoView());
        await frame.evaluate(() => document.fonts.ready);
        await frame.locator('.diagram img').first().waitFor({ state: 'visible' });
        const element = await frame.frameElement();
        await element.screenshot({ path: path.join(screenshotDir, mode + '.png'), animations: 'disabled' });
      }
      await frame.locator('#appearance').selectOption('auto');
      await session.detach();
    }

    const edit = new vscode.WorkspaceEdit();
    edit.insert(file, new vscode.Position(0, 0), '## زنده\n\n');
    await vscode.workspace.applyEdit(edit);
    await frame.getByRole('heading', { name: 'زنده' }).waitFor({ state: 'visible' });
    const restore = new vscode.WorkspaceEdit();
    restore.delete(file, new vscode.Range(0, 0, 2, 0));
    assert.ok(await vscode.workspace.applyEdit(restore));
    assert.ok(await (await vscode.workspace.openTextDocument(file)).save());
    await frame.getByRole('heading', { name: 'زنده' }).waitFor({ state: 'detached' });

    await frame.getByRole('link', { name: 'Linked section' }).click();
    const linked = await findWebview(browser, 'Second document');
    await until(() => linked.locator('#content h2').evaluate((node) => node.getBoundingClientRect().top < innerHeight), 'cross-document heading anchor');

    await linked.locator('#files-toggle').click();
    await linked.locator('#files-back').click();
    const previous = await findWebview(browser, 'راهنمای استقرار');
    await previous.locator('#files-panel button[data-action="open"]').filter({ hasText: 'Linked section' }).click();
    let destination = await findWebview(browser, 'Second document');
    await destination.locator('#files-list [aria-current="page"]').waitFor();
    const oldTreeRequest = await previous.evaluate(() => window.__readerLastTree);
    assert.ok(oldTreeRequest?.sessionId, 'capture a real message from the retained reader');
    const column = vscode.window.tabGroups.activeTabGroup.viewColumn;
    await vscode.commands.executeCommand('vscode.openWith', file, VIEW_TYPE, { viewColumn: column });
    const retained = await findWebview(browser, 'راهنمای استقرار');
    await retained.locator('#files-breadcrumb [aria-current="page"]').getByText('نمونه.md', { exact: true }).waitFor();
    await until(() => retained.locator('#files-forward').isEnabled(), 'Forward in manually activated retained panel');
    const currentRequest = await retained.evaluate(() => window.__readerLastTree.request);
    await retained.evaluate((stale) => window.__readerPost({ ...stale, action: 'open' }), oldTreeRequest);
    await retained.waitForFunction((request) => window.__readerLastTree.request > request, currentRequest);
    await retained.locator('#files-list button[data-action="open"]').filter({ hasText: 'Linked section' }).waitFor();
    assert.equal(activeInput().uri.toString(), file.toString());
    await retained.locator('#files-forward').click();
    const afterForward = await findWebview(browser, 'Second document');
    await until(() => afterForward.locator('#content h2').evaluate((node) => node.getBoundingClientRect().top < innerHeight), 'heading anchor after Forward');
    await afterForward.locator('#files-back').click();
    const beforeBuffer = await findWebview(browser, 'راهنمای استقرار');
    const oldDisclosure = beforeBuffer.locator('#files-list button[aria-label="Expand Linked section"]');
    await oldDisclosure.click();
    await beforeBuffer.locator('#files-list').getByText('No Markdown items').waitFor();
    await oldDisclosure.click();

    const raw = await vscode.workspace.openTextDocument(target);
    const originalChild = raw.getText();
    await vscode.commands.executeCommand('mdReaderRtl.editSource', target);
    const changedLink = new vscode.WorkspaceEdit();
    changedLink.insert(target, new vscode.Position(raw.lineCount - 1, 0), '[Unsaved child link](نمونه.md)\n\n');
    assert.ok(await vscode.workspace.applyEdit(changedLink));
    assert.ok(raw.isDirty);
    await vscode.commands.executeCommand('vscode.openWith', file, VIEW_TYPE, { viewColumn: column });
    const fromBuffer = await findWebview(browser, 'راهنمای استقرار');
    const disclosure = fromBuffer.locator('#files-list button[aria-label="Expand Linked section"]');
    await disclosure.click();
    await fromBuffer.locator('#files-list button[data-action="open"]').filter({ hasText: 'Unsaved child link' }).waitFor();
    assert.ok(raw.isDirty);
    const textTab = vscode.window.tabGroups.all.flatMap((group) => group.tabs)
      .find((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === target.toString());
    assert.ok(textTab?.isDirty);
    const undo = new vscode.WorkspaceEdit();
    undo.replace(target, new vscode.Range(new vscode.Position(0, 0), raw.positionAt(raw.getText().length)), originalChild);
    assert.ok(await vscode.workspace.applyEdit(undo));
    assert.ok(await raw.save());
    await closeTabs();

    // Exercise the settings interaction in a fresh reader after verifying retained-panel navigation above.
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', target);
    await until(() => readerActive() && activeInput().uri.toString() === target.toString(), 'target reader for localized settings');
    destination = await findWebview(browser, 'Second document');
    await destination.locator('#settings-open').click();
    const dialog = destination.locator('#reader-settings[open]');
    await dialog.waitFor();
    await dialog.locator('[data-preference="language"]').selectOption('fa');
    await destination.locator('html[lang="fa"][dir="rtl"]').waitFor();
    const localizedEdit = new vscode.WorkspaceEdit();
    localizedEdit.insert(target, new vscode.Position(1, 0), '\n![fixture](https://example.invalid/missing.png)\n');
    assert.ok(await vscode.workspace.applyEdit(localizedEdit));
    await destination.getByRole('img', { name: /تصویر در دسترس نیست.*fixture/ }).waitFor();
    assert.ok(await (await vscode.workspace.openTextDocument(target)).save());
    assert.equal(await destination.locator('#content').getAttribute('dir'), 'ltr');
    await dialog.locator('[data-preference="widthMode"]').selectOption('full');
    await until(() => destination.locator('body').evaluate((body) => body.style.getPropertyValue('--document-width') === '100%'), 'full width setting');
    await dialog.locator('[data-preference="fontPreset"]').selectOption('dastkhat');
    await until(() => destination.locator('body').evaluate((body) => body.style.getPropertyValue('--prose-font') === 'Dastkhat'), 'offline font setting');
    await destination.locator('#content').evaluate(() => document.fonts.load('17px Dastkhat'));
    await dialog.locator('[data-reset="typography"]').click();
    await dialog.locator('[data-reset="layout"]').click();
    await dialog.locator('[data-reset="language"]').click();
    await destination.locator('html[lang="en"]').waitFor();
    await dialog.locator('#settings-close').click();
    await closeTabs();

    await vscode.commands.executeCommand('mdReaderRtl.openViewer', file);
    const reopened = await findWebview(browser, 'راهنمای استقرار');
    const visualDocument = await vscode.workspace.openTextDocument(file);
    const oldHeading = visualDocument.lineAt(0).text;
    const marker = 'تغییر بصری';
    await reopened.locator('#visual-mode').click();
    await reopened.locator('#markdown-visual .visual-block h1').first().click();
    const editable = reopened.locator('.ProseMirror');
    await editable.waitFor();
    await editable.press('Control+a');
    await editable.press('Backspace');
    await editable.pressSequentially(marker);
    await until(() => visualDocument.getText().includes(marker), 'visual text reaches native TextDocument');
    assert.ok(visualDocument.isDirty, 'the native document owns the unsaved edit');
    await reopened.locator('#editor-pane[aria-busy="false"]').waitFor();
    await reopened.locator('#read-mode').click();
    await reopened.locator('#content').getByText(marker, { exact: true }).waitFor();
    await reopened.getByRole('button', { name: 'Edit Source' }).click();
    await until(() => sourceBesideReader(file), 'source tab beside the reader');
    await sleep(350);
    assert.ok(sourceBesideReader(file), 'Edit Source keeps a text tab open beside the viewer');
    const restoreHeading = new vscode.WorkspaceEdit();
    restoreHeading.replace(file, visualDocument.lineAt(0).range, oldHeading);
    assert.ok(await vscode.workspace.applyEdit(restoreHeading));
    assert.ok(await visualDocument.save());
    await closeTabs();
    // Let VS Code's close/reopen event window settle before performing a separate open.
    await sleep(350);

    let recoveryFile = vscode.Uri.file(path.join(workspace, 'recovery.md'));
    const recoveryOriginal = '# Recovery fixture\n\nOriginal paragraph\n';
    fs.writeFileSync(recoveryFile.fsPath, recoveryOriginal);
    const openRecovery = async () => {
      await vscode.commands.executeCommand('mdReaderRtl.openViewer', recoveryFile);
      return findWebview(browser, 'Recovery fixture');
    };
    const startRecoveryEdit = async () => {
      const frame = await openRecovery();
      await frame.evaluate(() => {
        window.addEventListener('message', (event) => {
          if (event.data?.type === 'editorState' && event.data.request && window.__holdVisualAck) {
            window.__heldVisualAck = event.data;
            event.stopImmediatePropagation();
          }
        }, true);
      });
      await frame.locator('#visual-mode').click();
      await frame.locator('#markdown-visual').getByText('Original paragraph', { exact: true }).click();
      return frame;
    };
    let recoveryFrame = await startRecoveryEdit();
    const insertPlainText = (locator, value) => locator.evaluate((element, content) => {
      const data = new DataTransfer();
      data.setData('text/plain', content);
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, value);
    await recoveryFrame.evaluate(() => {
      window.__holdVisualAck = true;
      window.__onlyFirstVisualEdit = true;
    });
    const pending = recoveryFrame.locator('.ProseMirror');
    await pending.press('End');
    await insertPlainText(pending, ' A');
    await recoveryFrame.waitForFunction(() => Boolean(window.__heldVisualAck));
    await insertPlainText(pending, ' B');
    await recoveryFrame.waitForFunction(() =>
      window.__lastDraftSequence >= 2 && window.__lastDraftReceipt?.sequence === window.__lastDraftSequence &&
      window.__lastDraftReceipt.retained, undefined, { timeout: 5000 });
    let recoveryDocument = await vscode.workspace.openTextDocument(recoveryFile);
    await until(() => recoveryDocument.getText().includes(' A'), 'first accepted Visual edit');
    assert.equal(recoveryDocument.lineAt(2).text, 'Original paragraph A');
    if (recoveryDocument.isDirty) await recoveryDocument.save();
    await until(() => !recoveryDocument.isDirty, 'saving only the first accepted Visual edit');
    await closeTabs();
    recoveryFrame = await openRecovery();
    const copyRecovery = recoveryFrame.getByRole('button', { name: 'Copy recovered draft', exact: true });
    await copyRecovery.click({ timeout: 4500 });
    assert.match(await vscode.env.clipboard.readText(), /Original paragraph A B/);
    assert.doesNotMatch(recoveryDocument.getText(), / A B/);
    await recoveryFrame.getByRole('button', { name: 'Discard recovered draft', exact: true }).click();
    await closeTabs();

    recoveryFile = vscode.Uri.file(path.join(workspace, 'recovery-stale.md'));
    fs.writeFileSync(recoveryFile.fsPath, recoveryOriginal);
    recoveryFrame = await startRecoveryEdit();
    await recoveryFrame.evaluate(() => { window.__holdVisualEdit = true; });
    await recoveryFrame.locator('.ProseMirror').press('End');
    await insertPlainText(recoveryFrame.locator('.ProseMirror'), ' draft');
    await recoveryFrame.waitForFunction(() => Boolean(window.__heldVisualEdit));
    recoveryDocument = await vscode.workspace.openTextDocument(recoveryFile);
    const competing = new vscode.WorkspaceEdit();
    competing.replace(recoveryFile, recoveryDocument.lineAt(2).range, 'Newer native text');
    assert.ok(await vscode.workspace.applyEdit(competing));
    assert.ok(await recoveryDocument.save());
    await recoveryFrame.evaluate(() => window.__readerPost(window.__heldVisualEdit));
    await recoveryFrame.getByRole('button', { name: 'Copy draft', exact: true }).waitFor();
    await closeTabs();
    recoveryFrame = await openRecovery();
    await recoveryFrame.getByRole('button', { name: 'Copy recovered draft', exact: true }).click();
    assert.match(await vscode.env.clipboard.readText(), /Original paragraph draft/);
    assert.match(recoveryDocument.getText(), /Newer native text/);
    await recoveryFrame.getByRole('button', { name: 'Discard recovered draft', exact: true }).click();
    await closeTabs();

    // Closing and reopening a clean native TextDocument after repeated oversized Visual pastes hitting
    // MAX_VISUAL_RECOVERY must recover the LATEST admitted draft rather than an older snapshot, and
    // opening native Source beside the Visual tab must not discard host recovery or overwrite the file.
    recoveryFile = vscode.Uri.file(path.join(workspace, 'recovery-oversized.md'));
    const oversizedOriginal = '# Oversized recovery\n\nSeed paragraph\n';
    fs.writeFileSync(recoveryFile.fsPath, oversizedOriginal);
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', recoveryFile);
    recoveryFrame = await findWebview(browser, 'Oversized recovery');
    await recoveryFrame.locator('#visual-mode').click();
    await recoveryFrame.locator('#markdown-visual').getByText('Seed paragraph', { exact: true }).click();
    const oversizedProse = recoveryFrame.locator('.ProseMirror');
    await oversizedProse.waitFor();
    let admittedChunks = 0;
    for (let i = 1; i <= 5; i++) {
      const marker = `VSIX_CHUNK_${i}_`;
      const payload = marker + 'k'.repeat(120 * 1024 - marker.length);
      const before = await oversizedProse.innerText();
      await insertPlainText(oversizedProse, payload);
      await sleep(80);
      const after = await oversizedProse.innerText();
      if (after !== before) {
        admittedChunks++;
        assert.ok(after.includes(marker));
      } else {
        assert.ok(!after.includes(marker));
        break;
      }
    }
    assert.ok(admittedChunks >= 3 && admittedChunks <= 4, `expected 3-4 admitted chunks, got ${admittedChunks}`);
    await recoveryFrame.locator('#editor-pane[data-recovery-state="retained"]').waitFor({ timeout: 5000 });
    await recoveryFrame.waitForFunction(() =>
      window.__lastDraftSequence >= 1 && window.__lastDraftReceipt?.sequence === window.__lastDraftSequence &&
      window.__lastDraftReceipt.retained, undefined, { timeout: 5000 });
    const oversizedDoc = await vscode.workspace.openTextDocument(recoveryFile);
    assert.equal(oversizedDoc.isDirty, false, 'oversized rejected Visual pastes must leave native document clean');
    assert.equal(oversizedDoc.getText(), oversizedOriginal);
    await recoveryFrame.getByRole('button', { name: 'Open Source', exact: true }).click();
    await until(() => sourceBesideReader(recoveryFile), 'non-destructive Open Source beside Visual tab');
    assert.equal(oversizedDoc.getText(), oversizedOriginal);
    await closeTabs();
    await sleep(350);

    await vscode.commands.executeCommand('mdReaderRtl.openViewer', recoveryFile);
    recoveryFrame = await findWebview(browser, 'Oversized recovery');
    await recoveryFrame.getByRole('button', { name: 'Copy recovered draft', exact: true }).click({ timeout: 4500 });
    const recoveredPayload = JSON.parse(await vscode.env.clipboard.readText());
    assert.equal(recoveredPayload.markdown, oversizedOriginal);
    const recoveredText = JSON.stringify(recoveredPayload.attemptedBlock);
    assert.ok(recoveredText.includes(`VSIX_CHUNK_${admittedChunks}_`), 'must recover the latest admitted Visual snapshot');
    assert.ok(!recoveredText.includes(`VSIX_CHUNK_${admittedChunks + 1}_`), 'rejected overflow paste must never appear');
    assert.equal(oversizedDoc.getText(), oversizedOriginal);
    await recoveryFrame.getByRole('button', { name: 'Discard recovered draft', exact: true }).click();
    await closeTabs();

    // P1 concurrent native revision while a Visual table attempt is unresolved:
    // native edits before the table (including an over-budget native edit) must NOT replace the live
    // attempted block, clear host recovery, or hide recovery controls; closing/reopening must still
    // recover the original matching Markdown, range, and marker while leaving the newer native file intact.
    recoveryFile = vscode.Uri.file(path.join(workspace, 'recovery-concurrent.md'));
    const concurrentOriginal = '# Concurrent recovery\n\nIntro block\n\n| ColA | ColB |\n| --- | --- |\n| cell1 | cell2 |\n';
    fs.writeFileSync(recoveryFile.fsPath, concurrentOriginal);
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', recoveryFile);
    recoveryFrame = await findWebview(browser, 'Concurrent recovery');
    const concurrentDoc = await vscode.workspace.openTextDocument(recoveryFile);
    const baseVersion = concurrentDoc.version;
    await recoveryFrame.locator('#visual-mode').click();
    await recoveryFrame.locator('#markdown-visual .visual-block td').first().click();
    const concurrentProse = recoveryFrame.locator('.ProseMirror');
    await concurrentProse.locator('table').waitFor();
    const concurrentMarker = 'VSIXCONCURRENT7319';
    await insertPlainText(concurrentProse, `lineA\n${concurrentMarker}`);
    await recoveryFrame.locator('#editor-pane[data-recovery-state="retained"]').waitFor({ timeout: 5000 });
    await recoveryFrame.waitForFunction(() =>
      window.__lastDraftSequence >= 1 && window.__lastDraftReceipt?.sequence === window.__lastDraftSequence &&
      window.__lastDraftReceipt.retained, undefined, { timeout: 5000 });

    // Modify and save the native TextDocument BEFORE the table.
    const nativePrefix = 'Native prefix before table\n\n';
    const nativeUpdate = new vscode.WorkspaceEdit();
    nativeUpdate.insert(recoveryFile, new vscode.Position(0, 0), nativePrefix);
    assert.ok(await vscode.workspace.applyEdit(nativeUpdate));
    assert.ok(await concurrentDoc.save());
    const newerNativeText = concurrentDoc.getText();
    assert.equal(newerNativeText, nativePrefix + concurrentOriginal);

    // Wait for custom editor to reflect the concurrent native revision without discarding the attempt.
    await recoveryFrame.locator('#editor-pane .editor-status').first().getByText(/changed in another editor/i).waitFor({ timeout: 5000 });
    assert.equal(await recoveryFrame.getByRole('button', { name: 'Copy draft', exact: true }).isVisible(), true);
    assert.equal(await recoveryFrame.getByRole('button', { name: 'Open Source', exact: true }).isVisible(), true);
    assert.equal(await recoveryFrame.getByRole('button', { name: 'Load current text', exact: true }).isVisible(), true);

    await recoveryFrame.getByRole('button', { name: 'Copy draft', exact: true }).click();
    await recoveryFrame.locator('#reader-status').getByText('Draft copied to clipboard.', { exact: true }).waitFor({ timeout: 5000 });
    const liveCopied = JSON.parse(await vscode.env.clipboard.readText());
    assert.equal(liveCopied.revision, baseVersion, 'live copy must keep original base revision');
    assert.equal(liveCopied.markdown, concurrentOriginal, 'live copy must keep original pre-change Markdown');
    assert.equal(
      liveCopied.markdown.slice(liveCopied.attemptedBlock.start, liveCopied.attemptedBlock.end),
      liveCopied.attemptedBlock.source,
      'live copy range must match original Markdown'
    );
    assert.match(JSON.stringify(liveCopied.attemptedBlock.visualBlock), new RegExp(concurrentMarker));

    // Attempt to click an unrelated Visual block -> must NOT switch away or discard the unresolved attempt.
    await recoveryFrame.locator('#markdown-visual .visual-block p', { hasText: 'Intro block' }).click();
    await sleep(150);
    assert.ok((await concurrentProse.innerText()).includes(concurrentMarker), 'unrelated click must not clear attempted table cell');

    // A newer native document exceeding the Visual budget must NOT trigger automatic Source fallback or hide recovery.
    const overBudgetText = Array.from({ length: 530 }, (_, i) => `Budget paragraph ${i}`).join('\n\n') + '\n';
    const overBudgetEdit = new vscode.WorkspaceEdit();
    overBudgetEdit.replace(
      recoveryFile,
      new vscode.Range(new vscode.Position(0, 0), concurrentDoc.positionAt(concurrentDoc.getText().length)),
      overBudgetText
    );
    assert.ok(await vscode.workspace.applyEdit(overBudgetEdit));
    assert.ok(await concurrentDoc.save());
    await sleep(250);
    assert.equal(await recoveryFrame.locator('#markdown-visual').isVisible(), true, 'over-budget external edit must not hide unresolved attempt');
    assert.equal(sourceBesideReader(recoveryFile), false, 'over-budget external edit must not auto-open Source over unresolved attempt');

    // Restore newerNativeText as the saved native document before close/reopen.
    const restoreNative = new vscode.WorkspaceEdit();
    restoreNative.replace(
      recoveryFile,
      new vscode.Range(new vscode.Position(0, 0), concurrentDoc.positionAt(concurrentDoc.getText().length)),
      newerNativeText
    );
    assert.ok(await vscode.workspace.applyEdit(restoreNative));
    assert.ok(await concurrentDoc.save());

    // Close and reopen custom editor -> verify host recovery still contains exact original payload & marker, while newer native file stays unchanged.
    await closeTabs();
    await sleep(350);
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', recoveryFile);
    recoveryFrame = await findWebview(browser, 'Concurrent recovery');
    const reopenedConcurrentDoc = await vscode.workspace.openTextDocument(recoveryFile);
    await recoveryFrame.getByRole('button', { name: 'Copy recovered draft', exact: true }).click({ timeout: 4500 });
    const reopenedPayload = JSON.parse(await vscode.env.clipboard.readText());
    assert.equal(reopenedPayload.revision, baseVersion);
    assert.equal(reopenedPayload.markdown, concurrentOriginal);
    assert.equal(
      reopenedPayload.markdown.slice(reopenedPayload.attemptedBlock.start, reopenedPayload.attemptedBlock.end),
      reopenedPayload.attemptedBlock.source
    );
    assert.match(JSON.stringify(reopenedPayload.attemptedBlock.visualBlock), new RegExp(concurrentMarker));
    assert.equal(reopenedConcurrentDoc.getText(), newerNativeText, 'recovery must never overwrite newer native document');

    // Explicitly discard recovery and verify ordinary Visual editing resumes on the newer native document.
    await recoveryFrame.getByRole('button', { name: 'Discard recovered draft', exact: true }).click();
    await recoveryFrame.locator('#visual-mode').click();
    await recoveryFrame.locator('#markdown-visual .visual-block p', { hasText: 'Native prefix before table' }).click();
    const resumedProse = recoveryFrame.locator('.ProseMirror');
    await resumedProse.waitFor();
    await resumedProse.press('End');
    await insertPlainText(resumedProse, ' resumed');
    await until(() => reopenedConcurrentDoc.getText().includes('Native prefix before table resumed'), 'ordinary Visual editing resumes after explicit discard');
    if (reopenedConcurrentDoc.isDirty) await reopenedConcurrentDoc.save();
    await closeTabs();

    const simultaneous = vscode.Uri.file(path.join(workspace, 'simultaneous.md'));
    fs.writeFileSync(simultaneous.fsPath, '# Shared views\n\nOriginal paragraph\n');
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', simultaneous);
    const firstGroup = vscode.window.tabGroups.activeTabGroup.viewColumn;
    const firstView = await findWebview(browser, 'Shared views');
    await firstView.locator('#visual-mode').click();
    await firstView.locator('#markdown-visual').getByText('Original paragraph').waitFor();
    await vscode.commands.executeCommand('vscode.openWith', simultaneous, VIEW_TYPE, { viewColumn: vscode.ViewColumn.Beside });
    const secondGroup = vscode.window.tabGroups.activeTabGroup.viewColumn;
    assert.notEqual(secondGroup, firstGroup);
    const secondView = await until(async () => {
      for (const page of browser.contexts().flatMap((context) => context.pages())) {
        for (const candidate of page.frames()) {
          if (candidate !== firstView && await candidate.locator('#content h1', { hasText: 'Shared views' }).isVisible().catch(() => false)) return candidate;
        }
      }
      return null;
    }, 'a second visible custom editor');
    await secondView.locator('#visual-mode').click();
    await secondView.locator('#markdown-visual').getByText('Original paragraph').click();
    const secondEditor = secondView.locator('.ProseMirror');
    await secondEditor.press('End');
    await insertPlainText(secondEditor, ' shared');
    await secondEditor.press('Control+s');
    await until(() => fs.readFileSync(simultaneous.fsPath, 'utf8').includes('paragraph shared'), 'Ctrl+S after a Visual change');
    await firstView.locator('#markdown-visual').getByText('Original paragraph shared').waitFor();

    await vscode.commands.executeCommand('mdReaderRtl.editSource', simultaneous);
    const sharedDocument = await vscode.workspace.openTextDocument(simultaneous);
    await vscode.commands.executeCommand('undo');
    await until(() => !sharedDocument.getText().includes('paragraph shared'), 'native undo of Visual WorkspaceEdit');
    await vscode.commands.executeCommand('redo');
    await until(() => sharedDocument.getText().includes('paragraph shared'), 'native redo of Visual WorkspaceEdit');
    if (sharedDocument.isDirty) await sharedDocument.save();
    await vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE, { viewColumn: firstGroup });
    await findWebview(browser, 'Second document');
    await vscode.commands.executeCommand('vscode.openWith', simultaneous, VIEW_TYPE, { viewColumn: firstGroup });
    await firstView.locator('#markdown-visual').getByText('Original paragraph shared').waitFor();
    await closeTabs();

    await vscode.commands.executeCommand('vscode.open', file);
    await until(readerHasReplacedText, 'reader reopened after edit source');
    await vscode.commands.executeCommand('workbench.action.reopenTextEditor');
    await until(() => activeInput() instanceof vscode.TabInputText, 'reopen as text');
    await sleep(350);
    assert.ok(activeInput() instanceof vscode.TabInputText);
    await closeTabs();

    const config = vscode.workspace.getConfiguration('mdReaderRtl');
    await config.update('openByDefault', false, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('vscode.open', file);
    await sleep(500);
    assert.ok(activeInput() instanceof vscode.TabInputText, 'Markdown opens as text when reader default is off');
    await config.update('openByDefault', undefined, vscode.ConfigurationTarget.Global);
    await closeTabs();

    // Dirty Markdown text tabs must stay in the text editor.
    await vscode.commands.executeCommand('vscode.open', file);
    await until(readerHasReplacedText, 'reader before dirty tab check');
    await vscode.commands.executeCommand('workbench.action.reopenTextEditor');
    await until(() => activeInput() instanceof vscode.TabInputText, 'text editor for dirty edit');
    const dirtyDoc = await vscode.workspace.openTextDocument(file);
    const dirtyEdit = new vscode.WorkspaceEdit();
    dirtyEdit.insert(file, new vscode.Position(0, 0), '<!-- dirty -->\n');
    assert.ok(await vscode.workspace.applyEdit(dirtyEdit));
    assert.ok(dirtyDoc.isDirty);
    await sleep(300);
    assert.ok(activeInput() instanceof vscode.TabInputText, 'dirty Markdown tab stays in text editor');
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await closeTabs();

    const diffSource = vscode.Uri.parse('reader-test:/old.md');
    const diffTarget = vscode.Uri.parse('reader-test:/new.md');
    const sub = vscode.workspace.registerTextDocumentContentProvider('reader-test', {
      provideTextDocumentContent: () => '# قدیمی\n',
    });
    try {
      for (const right of [file, diffTarget]) {
        await vscode.commands.executeCommand('vscode.diff', diffSource, right, 'Text diff');
        await until(() => activeInput() instanceof vscode.TabInputTextDiff, 'text diff tab');
        assert.ok(!readerActive());
        await closeTabs();
      }
      await vscode.commands.executeCommand('vscode.openWith', diffSource, VIEW_TYPE);
      const virtual = await findWebview(browser, 'قدیمی');
      await virtual.locator('#files-toggle').click();
      await virtual.locator('#files-list').getByText('File or folder unavailable').waitFor();
      await closeTabs();
    } finally {
      sub.dispose();
    }

    const standalone = path.join(path.dirname(workspace), 'standalone');
    const nested = path.join(standalone, 'پوشه');
    fs.mkdirSync(nested, { recursive: true });
    const index = vscode.Uri.file(path.join(standalone, 'index.md'));
    fs.writeFileSync(index.fsPath, '# Standalone index\n\n[Open nested](<پوشه/صفحه.md#هدف>)\n');
    fs.writeFileSync(path.join(nested, 'صفحه.md'), '# Standalone nested\n\n## هدف\n');
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', index);
    const outside = await findWebview(browser, 'Standalone index');
    await outside.locator('#files-toggle').click();
    await outside.locator('#files-list button[data-action="open"]').filter({ hasText: 'Open nested' }).click();
    const nestedOutside = await findWebview(browser, 'Standalone nested');
    await nestedOutside.locator('#files-back').click();
    const outsideAgain = await findWebview(browser, 'Standalone index');
    await until(() => outsideAgain.locator('#files-forward').isEnabled(), 'standalone file history remains available');

    const standaloneSource = await vscode.workspace.openTextDocument(index);
    const originalStandalone = standaloneSource.getText();
    fs.writeFileSync(path.join(standalone, 'alternate.md'), '# Alternate link target');
    const filesMode = outsideAgain.locator('#files-panel select');
    await filesMode.selectOption('folder');
    const folderBranch = outsideAgain.locator('#files-list button[data-action="expand"]').filter({ hasText: 'پوشه' });
    await folderBranch.click();
    const nestedButton = outsideAgain.locator('#files-list button[data-action="open"]').filter({ hasText: 'صفحه.md' });
    await nestedButton.waitFor();
    await filesMode.selectOption('linked');
    const oldLink = outsideAgain.locator('#files-list button[data-action="open"]').filter({ hasText: 'Open nested' });
    await oldLink.waitFor();

    const changeRootLink = new vscode.WorkspaceEdit();
    changeRootLink.replace(index, new vscode.Range(new vscode.Position(0, 0), standaloneSource.positionAt(originalStandalone.length)),
      '# Standalone unsaved edit\n\n[Replacement link](alternate.md)\n');
    assert.ok(await vscode.workspace.applyEdit(changeRootLink));
    await outsideAgain.locator('#content h1').getByText('Standalone unsaved edit', { exact: true }).waitFor();
    await outsideAgain.locator('#files-list button[data-action="open"]').filter({ hasText: 'Replacement link' }).waitFor();
    await oldLink.waitFor({ state: 'detached' });
    assert.ok(standaloneSource.isDirty);
    assert.equal(fs.readFileSync(index.fsPath, 'utf8'), originalStandalone);
    await filesMode.selectOption('folder');
    await nestedButton.waitFor();
    assert.equal(await folderBranch.getAttribute('aria-expanded'), 'true');
    await filesMode.selectOption('linked');

    const restoreRootLink = new vscode.WorkspaceEdit();
    restoreRootLink.replace(index, new vscode.Range(new vscode.Position(0, 0), standaloneSource.positionAt(standaloneSource.getText().length)),
      originalStandalone);
    assert.ok(await vscode.workspace.applyEdit(restoreRootLink));
    await oldLink.waitFor();
    assert.ok(await standaloneSource.save());

    // A different group starts its own navigation. Moving the active tab publishes that group's context.
    await vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE, { viewColumn: vscode.ViewColumn.Beside });
    const otherGroup = await findWebview(browser, 'Second document');
    await otherGroup.locator('#files-toggle').click();
    await otherGroup.locator('#files-breadcrumb [aria-current="page"]').getByText('دومین صفحه.md', { exact: true }).waitFor();
    assert.equal(await otherGroup.locator('#files-back').isDisabled(), true);
    await vscode.commands.executeCommand('workbench.action.moveEditorToPreviousGroup');
    const moved = await findWebview(browser, 'Second document');
    const moves = vscode.window.tabGroups.activeTabGroup;
    assert.equal(moves.activeTab.input.uri.toString(), target.toString());
    if (await moved.locator('#files-panel').isVisible()) {
      await moved.locator('#files-breadcrumb [aria-current="page"]').getByText('دومین صفحه.md', { exact: true }).waitFor();
    }
    await closeTabs();

    // Navigation of an existing sibling still works while the original buffer survives an on-disk deletion.
    const removed = vscode.Uri.file(path.join(standalone, 'removed.md'));
    fs.writeFileSync(removed.fsPath, '# Removed but open\n\n[Existing sibling](index.md)\n');
    const removedDocument = await vscode.workspace.openTextDocument(removed);
    const keepAlive = new vscode.WorkspaceEdit();
    keepAlive.insert(removed, new vscode.Position(0, 0), '<!-- keep dirty -->\n');
    assert.ok(await vscode.workspace.applyEdit(keepAlive));
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', removed);
    const removedFrame = await findWebview(browser, 'Removed but open');
    fs.unlinkSync(removed.fsPath);
    await removedFrame.getByRole('link', { name: 'Existing sibling' }).click();
    await findWebview(browser, 'Standalone index');
    assert.ok(removedDocument.isDirty);
    fs.writeFileSync(removed.fsPath, '# Removed but open\n\n[Existing sibling](index.md)\n');
    await removedDocument.save();
    await closeTabs();

    // Packaged cross-block Visual Undo/Redo on a CRLF + UTF-8 BOM file, plus external native edit invalidation.
    const historyFile = vscode.Uri.file(path.join(workspace, 'visual-history.md'));
    const historyOriginal = '\uFEFF# تاریخچه\r\n\r\nپاراگراف اول کلید\u200cواژه\r\n\r\nSecond English block\r\n';
    fs.writeFileSync(historyFile.fsPath, historyOriginal, 'utf8');
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', historyFile);
    const historyFrame = await findWebview(browser, 'تاریخچه');
    const historyDoc = await vscode.workspace.openTextDocument(historyFile);
    await historyFrame.locator('#visual-mode').click();
    await historyFrame.locator('#markdown-visual .visual-block p', { hasText: 'پاراگراف اول' }).click();
    const hProse = historyFrame.locator('.ProseMirror');
    await hProse.waitFor();
    await hProse.press('End');
    await insertPlainText(hProse, ' یک');
    await until(() => historyDoc.getText().includes('کلید\u200cواژه یک'), 'block A Visual edit accepted');
    await historyFrame.locator('#editor-pane[aria-busy="false"]').waitFor();
    const afterBlockA = historyDoc.getText();

    await historyFrame.locator('#markdown-visual .visual-block p', { hasText: 'Second English block' }).click();
    await hProse.getByText('Second English block').waitFor();
    await hProse.press('End');
    await insertPlainText(hProse, ' two');
    await until(() => historyDoc.getText().includes('Second English block two'), 'block B Visual edit accepted');
    await historyFrame.locator('#editor-pane[aria-busy="false"]').waitFor();
    const afterBlockB = historyDoc.getText();

    const hUndo = historyFrame.getByRole('button', { name: 'Undo', exact: true });
    const hRedo = historyFrame.getByRole('button', { name: 'Redo', exact: true });
    await hUndo.click();
    await until(() => historyDoc.getText() === afterBlockA, 'cross-block Visual undo B');
    await historyFrame.locator('#editor-pane[aria-busy="false"]').waitFor();
    await hUndo.click();
    await until(() => historyDoc.getText() === historyOriginal.replace(/^\uFEFF/, '') || historyDoc.getText() === historyOriginal, 'cross-block Visual undo A');
    await historyFrame.locator('#editor-pane[aria-busy="false"]').waitFor();

    await hRedo.click();
    await until(() => historyDoc.getText() === afterBlockA, 'cross-block Visual redo A');
    await historyFrame.locator('#editor-pane[aria-busy="false"]').waitFor();
    await hRedo.click();
    await until(() => historyDoc.getText() === afterBlockB, 'cross-block Visual redo B');
    await historyFrame.locator('#editor-pane[aria-busy="false"]').waitFor();

    // VS Code Visual Undo/Redo menu commands track per-tab context keys and route through Visual History.
    await until(() => api.getVisualContext().active && api.getVisualContext().canUndo && !api.getVisualContext().canRedo, 'Visual menu context keys after redo');
    await vscode.commands.executeCommand('mdReaderRtl.visualUndo');
    await until(() => historyDoc.getText() === afterBlockA, 'mdReaderRtl.visualUndo reverses block B');
    await until(() => api.getVisualContext().canUndo && api.getVisualContext().canRedo, 'Visual context keys expose undo and redo');
    await vscode.commands.executeCommand('mdReaderRtl.visualRedo');
    await until(() => historyDoc.getText() === afterBlockB, 'mdReaderRtl.visualRedo restores block B');

    // Switching to another reader tab clears stale context keys; switching back restores them.
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', target);
    await findWebview(browser, 'Second document');
    await until(() => !api.getVisualContext().active && !api.getVisualContext().canUndo && !api.getVisualContext().canRedo, 'switching to Reader tab clears Visual menu context keys');
    await vscode.commands.executeCommand('mdReaderRtl.openViewer', historyFile);
    await until(() => api.getVisualContext().active && api.getVisualContext().canUndo, 'returning to Visual tab restores Visual menu context keys');

    // Switching Visual -> Source text editor -> Visual -> Reader updates context keys cleanly.
    await vscode.commands.executeCommand('mdReaderRtl.editSource', historyFile);
    await until(() => !api.getVisualContext().active, 'switching to Source editor clears Visual menu context keys');
    await vscode.commands.executeCommand('vscode.openWith', historyFile, VIEW_TYPE, { viewColumn: vscode.ViewColumn.One });
    await until(() => api.getVisualContext().active && api.getVisualContext().canUndo, 'returning from Source restores Visual menu context keys');

    await historyFrame.getByRole('button', { name: 'Save', exact: true }).click();
    await until(() => !historyDoc.isDirty, 'save after cross-block Visual redo');
    const savedDisk = fs.readFileSync(historyFile.fsPath, 'utf8');
    assert.ok(savedDisk.startsWith('\uFEFF'), 'UTF-8 BOM preserved on disk');
    assert.ok(savedDisk.includes('\r\n'), 'CRLF line endings preserved on disk');
    assert.match(savedDisk, /کلید\u200cواژه یک\r\n\r\nSecond English block two/);

    // External native edit invalidates Visual history rather than replaying stale offsets.
    const extEdit = new vscode.WorkspaceEdit();
    extEdit.insert(historyFile, new vscode.Position(0, 0), '<!-- external -->\r\n');
    assert.ok(await vscode.workspace.applyEdit(extEdit));
    await until(async () => await hUndo.isDisabled(), 'external native edit disables Visual undo');
    assert.equal(await hRedo.isDisabled(), true);
    await until(() => api.getVisualContext().active && !api.getVisualContext().canUndo && !api.getVisualContext().canRedo, 'external edit disables Visual menu context keys');
    await historyFrame.locator('#read-mode').click();
    await until(() => !api.getVisualContext().active, 'switching to Reader mode clears Visual menu context keys');
    assert.ok(await historyDoc.save());
    await closeTabs();

    console.log('Integration passed: reader, offline assets, navigation, Visual cross-block undo/redo, draft recovery after close, native conflict, simultaneous views, hide/reveal, Ctrl+S, native undo/redo, Edit Source and diff views.');
  } finally {
    await browser.close();
  }
}

module.exports = { run };
