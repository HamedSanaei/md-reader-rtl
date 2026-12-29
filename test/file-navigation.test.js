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
  assert.equal(validMessage({ type: 'fileTree', action: 'open', mode: 'folder', request: 1, id: '../secret.md' }), false);
});
