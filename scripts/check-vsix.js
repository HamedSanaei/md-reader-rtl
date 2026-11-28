'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const Zip = require('adm-zip');
const manifest = require('../package.json');
const file = process.argv[2] || path.join(__dirname, '..', 'release', 'md-reader-rtl.vsix');
const archive = new Zip(file);

function read(name) {
  const entry = archive.getEntry(name);
  assert.ok(entry && entry.header.size > 0, 'missing ' + name);
  return archive.readAsText(entry);
}

const packed = JSON.parse(read('extension/package.json'));
assert.equal(packed.name, 'md-reader-rtl');
assert.equal(packed.publisher, 'HamedSanaei');
assert.equal(packed.version, manifest.version);
assert.equal(packed.contributes.customEditors[0].viewType, 'mdReaderRtl.viewer');
const xml = read('extension.vsixmanifest');
assert.match(xml, /Publisher="HamedSanaei"/);
assert.match(xml, /Id="md-reader-rtl"/);
const names = archive.getEntries().map((entry) => entry.entryName);
const license = names.find((name) => /^extension\/LICENSE(?:\.txt)?$/i.test(name));
assert.match(read(license), /Copyright \(c\) 2026 High Tech Business Solutions LLC/);
assert.match(read('extension/media/fonts/OFL.txt'), /SIL OPEN FONT LICENSE/);
assert.match(read('extension/dist/THIRD_PARTY_NOTICES.txt'), /mermaid.+MIT/);
for (const item of [
  'media/icon.png', 'media/fonts/Vazirmatn-Variable.woff2', 'media/viewer.js', 'media/viewer.css',
  'media/navigation.js', 'dist/extension.js', 'dist/diagrams.js',
]) read('extension/' + item);

const katex = read('extension/dist/katex/katex.min.css');
const fontUrls = [...katex.matchAll(/url\(["']?(fonts\/[^)"']+)/g)];
assert.ok(fontUrls.length >= 20, 'KaTeX font references missing');
for (const [, entry] of fontUrls) read('extension/dist/katex/' + entry);
const diagramFiles = names.filter((name) => /^extension\/dist\/chunks\/.*\.js$/.test(name));
assert.ok(diagramFiles.length > 10, 'Mermaid bundles missing');
for (const bundle of ['extension/dist/diagrams.js', ...diagramFiles]) {
  const code = read(bundle);
  for (const [, asset] of code.matchAll(/["'](\.\/(?:chunks\/)?[^"'\\/\s]+-[A-Z0-9]{8}\.js)["']/g)) {
    assert.ok(archive.getEntry(path.posix.join(path.posix.dirname(bundle), asset)), 'missing bundled import ' + asset);
  }
}
assert.ok(!names.some((name) => /\/(?:node_modules|src|test|\.git)\//.test(name)), 'development files in VSIX');
console.log('Verified VSIX identity, notices, webview assets, Mermaid bundles and KaTeX fonts.');

