'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const Zip = require('adm-zip');
const manifest = require('../package.json');
const { languages } = require('../src/i18n');
const file = process.argv[2] || path.join(__dirname, '..', 'release', 'md-reader-rtl-hs.vsix');
const expectedVersion = process.argv[3] || manifest.version;
const archive = new Zip(file);

function read(name) {
  const entry = archive.getEntry(name);
  assert.ok(entry && entry.header.size > 0, 'missing ' + name);
  return archive.readAsText(entry);
}

const packed = JSON.parse(read('extension/package.json'));
assert.equal(packed.name, 'md-reader-rtl-hs');
assert.equal(packed.publisher, 'HamedSanaei');
assert.equal(packed.displayName, 'Md Reader RTL');
assert.equal(packed.version, expectedVersion);
assert.equal(packed.contributes.customEditors[0].viewType, 'mdReaderRtl.viewer');
const xml = read('extension.vsixmanifest');
const identity = xml.match(/<Identity\b[^>]*>/)?.[0];
assert.ok(identity, 'missing VSIX manifest identity');
assert.match(identity, /\bPublisher="HamedSanaei"/);
assert.match(identity, /\bId="md-reader-rtl-hs"/);
assert.equal(identity.match(/\bVersion="([^"]+)"/)?.[1], expectedVersion);
assert.match(xml, /<DisplayName>Md Reader RTL<\/DisplayName>/);
const iconPath = 'extension/' + packed.icon;
const icon = archive.getEntry(iconPath);
const maxIconBytes = 1024 * 1024;
assert.ok(icon && icon.header.size > 0, 'missing ' + iconPath);
const iconBytes = archive.readFile(iconPath);
assert.equal(iconBytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Marketplace icon must be a PNG');
const iconWidth = iconBytes.readUInt32BE(16);
const iconHeight = iconBytes.readUInt32BE(20);
assert.ok(iconWidth > 0 && iconHeight > 0, 'Marketplace icon dimensions must be positive');
assert.ok(iconWidth <= 1024 && iconHeight <= 1024, 'Marketplace icon dimensions exceed 1024x1024 (' + iconWidth + 'x' + iconHeight + ')');
assert.ok(icon.header.size <= maxIconBytes, `Marketplace icon exceeds 1024 KB (${icon.header.size} bytes)`);

const names = archive.getEntries().map((entry) => entry.entryName);
assert.ok(!names.includes('extension/media/icon.png'), 'full-resolution desktop source icon must not be included in the VSIX');
const license = names.find((name) => /^extension\/LICENSE(?:\.txt)?$/i.test(name));
assert.match(read(license), /Copyright \(c\) 2026 High Tech Business Solutions LLC/);
assert.match(read('extension/media/fonts/OFL.txt'), /SIL OPEN FONT LICENSE/);
assert.match(read('extension/dist/THIRD_PARTY_NOTICES.txt'), /mermaid.+MIT/);
assert.match(read('extension/dist/THIRD_PARTY_NOTICES.txt'), /prosemirror-view.+MIT/);
const readmeEntry = names.find((name) => /^extension\/README\.md$/i.test(name));
assert.ok(readmeEntry, 'missing packaged README.md');
const readme = read(readmeEntry);
assert.match(readme, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl(?=[)\s]|$)/);
assert.match(readme, /https:\/\/marketplace\.visualstudio\.com\/items\?itemName=HamedSanaei\.md-reader-rtl-hs\b/);
assert.match(readme, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/latest\/download\/md-reader-rtl-hs-latest\.vsix(?=[)\s]|$)/);
assert.match(readme, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/latest\/download\/md-reader-rtl-hs-latest\.vsix\.sha256(?=[)\s]|$)/);
assert.match(readme, /Install from VSIX/);
assert.match(readme, /code --install-extension md-reader-rtl-hs-latest\.vsix/);
for (const [releaseUrl] of readme.matchAll(/https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases[^\s)>]*/gi)) {
  assert.match(
    releaseUrl,
    /^https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/(?:latest\/download|download\/v[^/\s]+)\/md-reader-rtl-hs-[^/\s]+\.vsix(?:\.sha256)?$/,
    `packaged Marketplace README must not link to generic GitHub Releases pages or non-VSIX assets: ${releaseUrl}`
  );
}
assert.doesNotMatch(readme, /USER_GUIDE\.md/i, 'packaged Marketplace README must not link to the mixed-host USER_GUIDE.md');
assert.doesNotMatch(readme, /\.exe\b/i, 'packaged Marketplace README must not link to standalone Windows EXE installers');
assert.doesNotMatch(readme, /MdReaderRTL-/i, 'packaged Marketplace README must not reference standalone Windows installer filenames');
assert.doesNotMatch(readme, /Standalone Windows app/i, 'packaged Marketplace README must not contain standalone Windows app promotion');
assert.doesNotMatch(readme, /standalone\s+(?:offline\s+)?Windows/i, 'packaged Marketplace README must not promote a standalone Windows application');
assert.doesNotMatch(readme, /WINDOWS_APP\.md/i, 'packaged Marketplace README must not link to GitHub-only desktop installation docs');
assert.doesNotMatch(
  readme,
  /(?:ARCHITECTURE|SECURITY|PERFORMANCE|PUBLISHING)\.md/i,
  'packaged Marketplace README must not link to mixed-host developer/release docs'
);
assert.match(readme, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/blob\/[^)\s]+\/CONTRIBUTING\.md/);
assert.match(readme, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/blob\/[^)\s]+\/docs\/MARKDOWN\.md/);
for (const item of [
  'media/fonts/Vazirmatn-Variable.woff2', 'media/viewer.js', 'media/viewer.css',
  'media/fonts/Dastkhat-Variable.woff2', 'media/fonts/Dastkhat-OFL.txt', 'package.nls.json',
  'media/navigation.js', 'dist/extension.js', 'dist/render.js', 'dist/diagrams.js', 'dist/editor.js',
]) read('extension/' + item);

for (const language of Object.keys(languages)) {
  read('extension/dist/locales/' + language + '.json');
  const suffix = language === 'en' ? '' : '.' + language.toLowerCase();
  read('extension/package.nls' + suffix + '.json');
  read('extension/dist/l10n/bundle.l10n' + suffix + '.json');
}
assert.match(read('extension/dist/THIRD_PARTY_NOTICES.txt'), /Dastkhat v1\.220.+SIL OFL 1\.1/);
const extensionEntry = archive.getEntry('extension/dist/extension.js');
assert.ok(extensionEntry.header.size < 64 * 1024, `dist/extension.js unexpectedly large (${extensionEntry.header.size} bytes)`);
const extensionCode = read('extension/dist/extension.js');
assert.match(extensionCode, /require\(["']\.\/render["']\)/, 'dist/extension.js must lazily require ./render');

const katex = read('extension/dist/katex/katex.min.css');
const fontUrls = [...katex.matchAll(/url\(["']?(fonts\/[^)"']+)/g)];
assert.ok(fontUrls.length >= 20, 'KaTeX font references missing');
for (const [, entry] of fontUrls) read('extension/dist/katex/' + entry);
const diagramFiles = names.filter((name) => /^extension\/dist\/chunks\/.*\.js$/.test(name));
assert.ok(diagramFiles.length > 10, 'Mermaid bundles missing');
for (const bundle of ['extension/dist/diagrams.js', 'extension/dist/editor.js', ...diagramFiles]) {
  const code = read(bundle);
  for (const [, asset] of code.matchAll(/["'](\.\/(?:chunks\/)?[^"'\\/\s]+-[A-Z0-9]{8}\.js)["']/g)) {
    assert.ok(archive.getEntry(path.posix.join(path.posix.dirname(bundle), asset)), 'missing bundled import ' + asset);
  }
}
assert.ok(!names.some((name) => /\/(?:node_modules|src|test|desktop|\.git)\//.test(name)), 'development or desktop files in VSIX');
console.log(`Verified ${packed.publisher}.${packed.name}@${packed.version}, notices, offline assets and the ${icon.header.size}-byte icon.`);
