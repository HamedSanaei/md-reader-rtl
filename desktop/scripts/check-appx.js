'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const repoRoot = path.resolve(__dirname, '..', '..');
const Zip = require(path.join(repoRoot, 'node_modules', 'adm-zip'));
const manifest = require('../package.json');
const { storeVersionFromSemver } = require('../lib/security');

const DEFAULT_APPLICATION_ID = 'MdReaderRTL';
const XML_NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(value) {
  if (typeof value !== 'string') return value;
  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, entity) => {
    if (entity.startsWith('#x')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : match;
    }
    return XML_NAMED_ENTITIES[entity] ?? match;
  });
}

function xmlAttr(tag, name) {
  if (typeof tag !== 'string') return undefined;
  const match = new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`).exec(tag);
  if (!match) return undefined;
  return decodeXmlEntities(match[1] !== undefined ? match[1] : match[2]);
}

function verifyAppxManifest(xml, options = {}) {
  const {
    version = manifest.version,
    testOnly = false,
    env = process.env,
  } = options;

  const identity = xml.match(/<Identity\b[^>]*>/)?.[0];
  assert.ok(identity, 'Missing <Identity> in AppxManifest.xml');
  assert.equal(xmlAttr(identity, 'ProcessorArchitecture'), 'x64', 'Expected x64 ProcessorArchitecture');

  const expectedStoreVersion = storeVersionFromSemver(version);
  assert.equal(xmlAttr(identity, 'Version'), expectedStoreVersion, `Expected Store version ${expectedStoreVersion}`);

  const applicationTag = xml.match(/<Application\b[^>]*>/)?.[0];
  assert.ok(applicationTag, 'Missing <Application> in AppxManifest.xml');

  const actualName = xmlAttr(identity, 'Name');
  const actualPublisher = xmlAttr(identity, 'Publisher');
  const rawPublisherDisplay = xml.match(/<PublisherDisplayName>([^<]*)<\/PublisherDisplayName>/)?.[1];
  const actualPublisherDisplay = rawPublisherDisplay !== undefined ? decodeXmlEntities(rawPublisherDisplay) : undefined;
  const actualAppId = xmlAttr(applicationTag, 'Id');
  const actualExecutable = xmlAttr(applicationTag, 'Executable');

  assert.ok(actualName, 'Missing Identity Name');
  assert.ok(actualPublisher && /^CN=/i.test(actualPublisher), 'Missing valid Identity Publisher');
  assert.ok(actualPublisherDisplay, 'Missing PublisherDisplayName');
  assert.ok(actualAppId, 'Missing Application Id');
  assert.ok(actualExecutable, 'Missing Application Executable');

  if (!testOnly) {
    assert.doesNotMatch(actualPublisher, /CN=(?:Example|Fake|Test|Placeholder)/i, 'Production AppX must not use a fake publisher');
  }

  // Verify decoded XML identity values against expected Partner Center values (including default ApplicationId).
  if (env.MS_STORE_IDENTITY_NAME) {
    assert.equal(actualName, env.MS_STORE_IDENTITY_NAME, 'AppX Identity Name mismatch');
  }
  if (env.MS_STORE_PUBLISHER) {
    assert.equal(actualPublisher, env.MS_STORE_PUBLISHER, 'AppX Identity Publisher mismatch');
  }
  if (env.MS_STORE_PUBLISHER_DISPLAY_NAME) {
    assert.equal(actualPublisherDisplay, env.MS_STORE_PUBLISHER_DISPLAY_NAME, 'AppX PublisherDisplayName mismatch');
  }
  const expectedAppId = env.MS_STORE_APPLICATION_ID || DEFAULT_APPLICATION_ID;
  assert.equal(actualAppId, expectedAppId, 'AppX Application Id mismatch');

  // Verify minimal capabilities: only runFullTrust (required for Electron Desktop Bridge).
  const capabilities = [...xml.matchAll(/<(?:\w+:)?Capability\s+Name=(?:"([^"]+)"|'([^']+)')/g)]
    .map((m) => decodeXmlEntities(m[1] !== undefined ? m[1] : m[2]));
  assert.deepEqual(capabilities, ['runFullTrust'], `Unexpected AppX capabilities: ${capabilities.join(', ')}`);

  // Verify Markdown file associations exist.
  assert.match(xml, /\.md<\/uap:FileType>/i);
  assert.match(xml, /\.markdown<\/uap:FileType>/i);

  return {
    actualName,
    actualPublisher,
    actualPublisherDisplay,
    actualAppId,
    actualExecutable,
    expectedStoreVersion,
    capabilities,
  };
}

function checkAppxFile(file, options = {}) {
  const archive = new Zip(file);
  const entry = archive.getEntry('AppxManifest.xml');
  assert.ok(entry && entry.header.size > 0, 'Missing AppxManifest.xml in AppX package');
  const xml = archive.readAsText(entry);
  const verified = verifyAppxManifest(xml, options);

  const entryNames = archive.getEntries().map((e) => {
    const normalized = e.entryName.replace(/\\/g, '/');
    try { return decodeURIComponent(normalized).toLowerCase(); } catch { return normalized.toLowerCase(); }
  });
  const normalizedExe = verified.actualExecutable.replace(/\\/g, '/').toLowerCase();
  assert.ok(entryNames.includes(normalizedExe), `Missing declared executable in AppX: ${verified.actualExecutable}`);
  assert.ok(entryNames.some((n) => n.endsWith('/resources/app.asar') || n === 'app/resources/app.asar'), 'Missing app.asar in AppX');

  for (const asset of [
    'assets/StoreLogo.png',
    'assets/Square44x44Logo.png',
    'assets/Square150x150Logo.png',
    'assets/Wide310x150Logo.png',
  ]) {
    assert.ok(entryNames.includes(asset.toLowerCase()), `Missing Store visual asset: ${asset}`);
  }
  return verified;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const testOnly = args.includes('--test-only');
  const positional = args.filter((a) => !a.startsWith('--'));
  const file = positional[0] || path.join(__dirname, '..', 'release', `MdReaderRTL-${manifest.version}-win-x64.appx`);
  const verified = checkAppxFile(file, { testOnly });
  console.log(
    `Verified ${testOnly ? 'TEST-ONLY ' : ''}AppX: Name=${verified.actualName}, Version=${verified.expectedStoreVersion}, ` +
    `AppId=${verified.actualAppId}, Capabilities=[${verified.capabilities.join(', ')}], Executable=${verified.actualExecutable}.`
  );
}

module.exports = { DEFAULT_APPLICATION_ID, checkAppxFile, decodeXmlEntities, verifyAppxManifest, xmlAttr };
