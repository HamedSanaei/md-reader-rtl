'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const repoRoot = path.resolve(__dirname, '..', '..');
const Zip = require(path.join(repoRoot, 'node_modules', 'adm-zip'));
const manifest = require('../package.json');
const { storeVersionFromSemver } = require('../lib/security');

const args = process.argv.slice(2);
const testOnly = args.includes('--test-only');
const positional = args.filter((a) => !a.startsWith('--'));
const file = positional[0] || path.join(__dirname, '..', 'release', `MdReaderRTL-${manifest.version}-win-x64.appx`);
const archive = new Zip(file);

const entry = archive.getEntry('AppxManifest.xml');
assert.ok(entry && entry.header.size > 0, 'Missing AppxManifest.xml in AppX package');
const xml = archive.readAsText(entry);

const identity = xml.match(/<Identity\b[^>]*>/)?.[0];
assert.ok(identity, 'Missing <Identity> in AppxManifest.xml');
assert.match(identity, /\bProcessorArchitecture="x64"/);

const expectedStoreVersion = storeVersionFromSemver(manifest.version);
assert.equal(identity.match(/\bVersion="([^"]+)"/)?.[1], expectedStoreVersion, `Expected Store version ${expectedStoreVersion}`);

const actualName = identity.match(/\bName="([^"]+)"/)?.[1];
const actualPublisher = identity.match(/\bPublisher="([^"]+)"/)?.[1];
const actualPublisherDisplay = xml.match(/<PublisherDisplayName>([^<]+)<\/PublisherDisplayName>/)?.[1];
const actualAppId = xml.match(/<Application\b[^>]*\bId="([^"]+)"/)?.[1];
const actualExecutable = xml.match(/<Application\b[^>]*\bExecutable="([^"]+)"/)?.[1];

assert.ok(actualName, 'Missing Identity Name');
assert.ok(actualPublisher && /^CN=/i.test(actualPublisher), 'Missing valid Identity Publisher');
assert.ok(actualPublisherDisplay, 'Missing PublisherDisplayName');
assert.ok(actualAppId, 'Missing Application Id');
assert.ok(actualExecutable, 'Missing Application Executable');

if (!testOnly) {
  assert.doesNotMatch(actualPublisher, /CN=(?:Example|Fake|Test|Placeholder)/i, 'Production AppX must not use a fake publisher');
}

// Verify exact expected identity values whenever provided via environment variables.
if (process.env.MS_STORE_IDENTITY_NAME) {
  assert.equal(actualName, process.env.MS_STORE_IDENTITY_NAME, 'AppX Identity Name mismatch');
}
if (process.env.MS_STORE_PUBLISHER) {
  assert.equal(actualPublisher, process.env.MS_STORE_PUBLISHER, 'AppX Identity Publisher mismatch');
}
if (process.env.MS_STORE_PUBLISHER_DISPLAY_NAME) {
  assert.equal(actualPublisherDisplay, process.env.MS_STORE_PUBLISHER_DISPLAY_NAME, 'AppX PublisherDisplayName mismatch');
}
if (process.env.MS_STORE_APPLICATION_ID) {
  assert.equal(actualAppId, process.env.MS_STORE_APPLICATION_ID, 'AppX Application Id mismatch');
}

// Verify minimal capabilities: only runFullTrust (required for Electron Desktop Bridge).
const capabilities = [...xml.matchAll(/<(?:\w+:)?Capability\s+Name="([^"]+)"/g)].map((m) => m[1]);
assert.deepEqual(capabilities, ['runFullTrust'], `Unexpected AppX capabilities: ${capabilities.join(', ')}`);

// Verify Markdown file associations, executable, ASAR, and Store visual assets exist.
assert.match(xml, /\.md<\/uap:FileType>/i);
assert.match(xml, /\.markdown<\/uap:FileType>/i);

const entryNames = archive.getEntries().map((e) => {
  const normalized = e.entryName.replace(/\\/g, '/');
  try { return decodeURIComponent(normalized).toLowerCase(); } catch { return normalized.toLowerCase(); }
});
const normalizedExe = actualExecutable.replace(/\\/g, '/').toLowerCase();
assert.ok(entryNames.includes(normalizedExe), `Missing declared executable in AppX: ${actualExecutable}`);
assert.ok(entryNames.some((n) => n.endsWith('/resources/app.asar') || n === 'app/resources/app.asar'), 'Missing app.asar in AppX');

for (const asset of [
  'assets/StoreLogo.png',
  'assets/Square44x44Logo.png',
  'assets/Square150x150Logo.png',
  'assets/Wide310x150Logo.png',
]) {
  assert.ok(entryNames.includes(asset.toLowerCase()), `Missing Store visual asset: ${asset}`);
}

console.log(
  `Verified ${testOnly ? 'TEST-ONLY ' : ''}AppX: Name=${actualName}, Version=${expectedStoreVersion}, ` +
  `AppId=${actualAppId}, Capabilities=[${capabilities.join(', ')}], Executable=${actualExecutable}.`
);
