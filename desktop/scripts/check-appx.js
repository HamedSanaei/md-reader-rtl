'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const repoRoot = path.resolve(__dirname, '..', '..');
const Zip = require(path.join(repoRoot, 'node_modules', 'adm-zip'));
const manifest = require('../package.json');
const { storeVersionFromSemver } = require('../lib/security');

const file = process.argv[2] || path.join(__dirname, '..', 'release', `MdReaderRTL-${manifest.version}-win-x64.appx`);
const archive = new Zip(file);

const entry = archive.getEntry('AppxManifest.xml');
assert.ok(entry && entry.header.size > 0, 'Missing AppxManifest.xml in AppX package');
const xml = archive.readAsText(entry);

const identity = xml.match(/<Identity\b[^>]*>/)?.[0];
assert.ok(identity, 'Missing <Identity> in AppxManifest.xml');
assert.match(identity, /\bProcessorArchitecture="x64"/);
const expectedStoreVersion = storeVersionFromSemver(manifest.version);
assert.equal(identity.match(/\bVersion="([^"]+)"/)?.[1], expectedStoreVersion, `Expected Store version ${expectedStoreVersion}`);
assert.doesNotMatch(identity, /CN=Example|CN=Fake|CN=Test|CN=Placeholder/i, 'AppX must not use a fake publisher');

// Verify minimal capabilities: only runFullTrust (required for Electron Desktop Bridge).
const capabilities = [...xml.matchAll(/<(?:\w+:)?Capability\s+Name="([^"]+)"/g)].map((m) => m[1]);
assert.deepEqual(capabilities, ['runFullTrust'], `Unexpected AppX capabilities: ${capabilities.join(', ')}`);

// Verify Markdown file associations and visual assets exist.
assert.match(xml, /\.md<\/uap:FileType>/i);
assert.match(xml, /\.markdown<\/uap:FileType>/i);
for (const asset of [
  'assets/StoreLogo.png',
  'assets/Square44x44Logo.png',
  'assets/Square150x150Logo.png',
  'assets/Wide310x150Logo.png',
]) {
  const found = archive.getEntries().some((e) => e.entryName.toLowerCase() === asset.toLowerCase());
  assert.ok(found, `Missing Store visual asset: ${asset}`);
}

console.log(`Verified AppX manifest (${expectedStoreVersion}), capabilities (${capabilities.join(', ')}), file associations, and Store assets.`);
