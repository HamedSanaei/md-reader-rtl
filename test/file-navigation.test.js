'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FileNavigation, canonicalRoot, readLinkSource } = require('../src/file-navigation');
const { markdownLinks } = require('../src/render');
const { validMessage } = require('../src/policy');

function workspace(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-tree-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'docs');
  fs.mkdirSync(root);
  return { base, root: canonicalRoot(root) };
}

test('linked documents use parser labels, bounded lazy cycles, canonical paths and fragments', async (t) => {
  const { root, base } = workspace(t);
  const main = path.join(root, 'a.md');
  const child = path.join(root, 'بخش دوم.markdown');
  fs.writeFileSync(path.join(base, 'secret.md'), '# Outside');
  fs.writeFileSync(main, [
    '# Index', '[**Read**](<بخش دوم.markdown#عنوان>)', '[Duplicate](<بخش دوم.markdown#عنوان>)',
    '[Heading](#index)', '[Other](./missing.md)', '[Blocked](../secret.md)', '[Website](https://example.invalid/)',
  ].join('\n\n'));
  fs.writeFileSync(child, '[Back](a.md)');
  const reads = [];
  const tree = new FileNavigation(root, (file) => { reads.push(file); return readLinkSource(file); }, markdownLinks);
  tree.record(main);
  assert.deepEqual(reads, []);
  let state = await tree.list('linked', 'list');
  assert.deepEqual(reads, [main]);
  const [page, missing, escape] = state.root.children;
  assert.equal(page.label, 'Read');
  assert.equal(missing.blocked, true);
  assert.equal(escape.blocked, true);
  assert.equal(tree.open('linked', escape.id), null);
  assert.deepEqual(tree.open('linked', page.id), { file: child, fragment: 'عنوان' });
  assert.equal(tree.open('folder', page.id), null);
  state = await tree.list('linked', 'expand', page.id);
  assert.deepEqual(reads, [main, child]);
  assert.equal(state.root.children[0].children[0].loop, true);
  assert.equal(state.root.children[0].children[0].expandable, false);
  tree.record(child, 'عنوان');
  assert.equal(tree.step(-1).file, main);
  assert.equal((await tree.list('linked', 'list')).root.active, true);
  tree.index = tree.step(-1).index;
  assert.equal((await tree.list('linked', 'list')).root.children[0].open, true);
  fs.rmSync(child);
  assert.equal(tree.open('linked', page.id), null);
});

test('folder tree limits work, ignores irrelevant directories, and follows the active branch on request', async (t) => {
  const { root, base } = workspace(t);
  const nested = path.join(root, '۰ پوشه');
  const document = path.join(nested, 'صفحه.md');
  for (const folder of [nested, path.join(root, 'node_modules'), path.join(root, '.git')]) fs.mkdirSync(folder);
  fs.writeFileSync(document, '# Heading');
  for (let i = 0; i < 180; i++) fs.writeFileSync(path.join(root, 'page-' + i + '.md'), '');
  fs.symlinkSync(base, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  const tree = new FileNavigation(root, () => assert.fail('folder view must not read Markdown'), markdownLinks);
  tree.record(document);
  const first = await tree.list('folder', 'list');
  assert.equal(first.root.children.length, 80);
  assert.equal(first.root.limited, true);
  assert.ok(first.root.children.every((entry) => !['escape', '.git', 'node_modules'].includes(entry.label)));
  assert.equal(first.root.children[0].children, undefined);
  const expanded = await tree.list('folder', 'locate');
  assert.equal(expanded.root.children[0].children[0].active, true);
  const stale = expanded.root.children[0].children[0].id;
  assert.equal(tree.choose(base), true);
  assert.equal(tree.open('folder', stale), null);
  tree.dispose();
  assert.equal(validMessage({ type: 'fileTree', action: 'open', mode: 'folder', request: 1, id: '../secret.md' }), false);
});

test('paginates beyond a directory scan and locates files omitted from the starting page', async (t) => {
  const { root } = workspace(t);
  for (let i = 0; i < 920; i++) fs.writeFileSync(path.join(root, 'ignore-' + i + '.txt'), '');
  const documents = Array.from({ length: 185 }, (_, i) => 'page-' + i + '.md');
  for (const name of documents) fs.writeFileSync(path.join(root, name), '');
  const tree = new FileNavigation(root, readLinkSource, markdownLinks);
  try {
    tree.record(path.join(root, documents[0]));
    const first = await tree.list('folder', 'list');
    assert.ok(first.root.children.length <= 80);
    const loaded = new Set(first.root.children.map(({ label }) => label));
    const late = documents.find((name) => !loaded.has(name));
    assert.ok(late);
    tree.record(path.join(root, late));
    let state = await tree.list('folder', 'locate');
    assert.ok(state.root.children.find(({ label }) => label === late).active);
    for (let i = 0; state.root.more && i < 8; i++) {
      state = await tree.list('folder', 'more', state.root.id);
    }
    assert.equal(state.root.more, false);
    assert.equal(state.root.children.length, documents.length);
    assert.deepEqual(new Set(state.root.children.map(({ label }) => label)), new Set(documents));
  } finally {
    tree.dispose();
  }
});

test('continues linked branches and notices edits, truncation, renames and deleted targets', async (t) => {
  const { root } = workspace(t);
  const main = path.join(root, 'a.md');
  const child = path.join(root, 'child.md');
  const firstDest = path.join(root, 'initial.md');
  const secondDest = path.join(root, 'changed.md');
  fs.writeFileSync(main, '[Child](child.md)\n\n' +
    Array.from({ length: 185 }, (_, i) => '[Entry](missing-' + i + '.md)').join('\n\n'));
  fs.writeFileSync(child, '[Old](initial.md)');
  fs.writeFileSync(firstDest, '');
  fs.writeFileSync(secondDest, '');
  const tree = new FileNavigation(root, readLinkSource, markdownLinks);
  tree.record(main);
  let state = await tree.list('linked', 'list');
  assert.equal(state.root.children.length, 80);
  assert.equal(state.root.more, true);
  state = await tree.list('linked', 'more', state.root.id);
  assert.equal(state.root.children.length, 160);
  state = await tree.list('linked', 'more', state.root.id);
  assert.equal(state.root.children.length, 186);
  assert.equal(state.root.more, false);
  const childId = state.root.children[0].id;
  state = await tree.list('linked', 'expand', childId);
  const existing = state.root.children[0].children[0].id;
  assert.equal(tree.open('linked', existing).file, firstDest);
  fs.renameSync(firstDest, path.join(root, 'renamed.md'));
  assert.equal(tree.open('linked', existing), null);
  fs.writeFileSync(child, '[Edited label](changed.md)');
  await tree.list('linked', 'expand', childId);
  state = await tree.list('linked', 'expand', childId);
  assert.equal(state.root.children[0].children[0].label, 'Edited label');
  assert.equal(tree.open('linked', existing), null);
  fs.rmSync(secondDest);
  assert.equal(tree.open('linked', state.root.children[0].children[0].id), null);
  fs.writeFileSync(main, '[Child](child.md)\n\n' + 'x'.repeat(400 * 1024));
  state = await tree.list('linked', 'refresh');
  assert.equal(state.root.sourceLimited, true);
});

test('tree policy requires the current opaque context for stateful actions', (t) => {
  const { root } = workspace(t);
  const first = new FileNavigation(root, readLinkSource, markdownLinks);
  const second = new FileNavigation(root, readLinkSource, markdownLinks);
  const request = { type: 'fileTree', action: 'open', mode: 'linked', request: 1, id: '2' };
  assert.equal(validMessage(request), false);
  assert.equal(validMessage({ ...request, action: 'list' }), true);
  const context = first.context();
  assert.equal(validMessage({ ...request, ...context }), true);
  assert.equal(first.matches(context), true);
  assert.equal(second.matches(context), false);
  first.record(path.join(root, 'document.md'));
  assert.equal(first.matches(context), false);
});

test('history skips deleted and renamed documents in both directions and preserves fragments', async (t) => {
  const { root } = workspace(t);
  const files = ['a', 'b', 'c', 'd'].map((name) => path.join(root, name + '.md'));
  for (const file of files) fs.writeFileSync(file, '# Heading');
  const tree = new FileNavigation(root, readLinkSource, markdownLinks);
  for (const [index, file] of files.entries()) tree.record(file, 'section-' + index);
  fs.unlinkSync(files[1]);
  fs.renameSync(files[2], path.join(root, 'renamed.md'));
  assert.equal(tree.step(0), null);
  assert.equal(tree.step(2), null);
  assert.deepEqual(tree.step(-1), { file: files[0], fragment: 'section-0', index: 0 });
  tree.position(tree.step(-1).index);
  let snapshot = await tree.list('linked', 'list');
  assert.equal(snapshot.back, false);
  assert.equal(snapshot.forward, true);
  assert.deepEqual(tree.step(1), { file: files[3], fragment: 'section-3', index: 3 });
  tree.position(3);
  fs.unlinkSync(files[0]);
  snapshot = await tree.list('linked', 'list');
  assert.equal(snapshot.back, false);
  assert.equal(snapshot.forward, false);
});

test('history skips a former folder and a path replaced by an outside junction or symlink', async (t) => {
  const { root, base } = workspace(t);
  const initial = path.join(root, 'initial.md');
  const current = path.join(root, 'current.md');
  const branch = path.join(root, 'branch');
  const former = path.join(base, 'former');
  const selected = path.join(base, 'selected');
  for (const folder of [branch, former, selected]) fs.mkdirSync(folder);
  const escaped = path.join(branch, 'page.md');
  const formerFile = path.join(former, 'page.md');
  for (const file of [initial, formerFile, escaped, current]) fs.writeFileSync(file, '# Heading');
  const tree = new FileNavigation(root, readLinkSource, markdownLinks);
  assert.equal(tree.choose(former), true);
  for (const file of [initial, escaped, formerFile, current]) tree.record(file);
  assert.equal(tree.step(-1).file, formerFile);
  assert.equal(tree.choose(selected), true);
  fs.renameSync(branch, path.join(root, 'original-branch'));
  fs.symlinkSync(former, branch, process.platform === 'win32' ? 'junction' : 'dir');
  assert.ok(!tree.target({ file: formerFile }));
  assert.ok(!tree.target({ file: escaped }));
  assert.deepEqual(tree.step(-1), { file: initial, fragment: '', index: 0 });
  fs.unlinkSync(initial);
  assert.equal((await tree.list('linked', 'list')).back, false);
});
