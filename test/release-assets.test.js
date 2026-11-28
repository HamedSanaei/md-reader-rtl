'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { prepareAssets, verifyAssets } = require('../scripts/release-assets');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'build.vsix');
  const binary = Buffer.from([0, 5, 250, 255, 10]);
  fs.writeFileSync(source, binary);
  return { source, binary, directory: path.join(root, 'publish') };
}

test('stable releases stage exact copies with two verifiable SHA-256 files', (t) => {
  const { source, binary, directory } = fixture(t);
  prepareAssets(source, directory, '0.2.3');
  const plan = verifyAssets(directory, '0.2.3');
  assert.equal(plan.prerelease, false);
  assert.deepEqual(plan.packages, ['md-reader-rtl-hs-0.2.3.vsix', 'md-reader-rtl-hs-latest.vsix']);
  const digest = createHash('sha256').update(binary).digest('hex');
  for (const name of plan.packages) {
    const pathToAsset = path.join(directory, name);
    assert.deepEqual(fs.readFileSync(pathToAsset), binary);
    assert.equal(fs.readFileSync(pathToAsset + '.sha256', 'utf8'), `${digest}  ${name}\n`);
  }
  assert.throws(() => prepareAssets(source, directory, '0.2.3'), { code: 'EEXIST' });
});

test('release candidates omit the latest asset and reject unexpected aliases', (t) => {
  const { source, directory } = fixture(t);
  prepareAssets(source, directory, '1.0.0-rc.1');
  const plan = verifyAssets(directory, '1.0.0-rc.1');
  assert.equal(plan.prerelease, true);
  assert.deepEqual(fs.readdirSync(directory).sort(), [
    'md-reader-rtl-hs-1.0.0-rc.1.vsix', 'md-reader-rtl-hs-1.0.0-rc.1.vsix.sha256',
  ]);
  fs.copyFileSync(source, path.join(directory, 'md-reader-rtl-hs-latest.vsix'));
  assert.throws(() => verifyAssets(directory, '1.0.0-rc.1'), /Unexpected release assets/);
});

test('stable verification rejects corrupted and separately checksummed aliases', (t) => {
  const { source, directory } = fixture(t);
  prepareAssets(source, directory, '1.0.0');
  const name = 'md-reader-rtl-hs-latest.vsix';
  const alias = path.join(directory, name);
  const wrong = Buffer.from('a different package');
  fs.writeFileSync(alias, wrong);
  assert.throws(() => verifyAssets(directory, '1.0.0'), /Invalid checksum/);
  const digest = createHash('sha256').update(wrong).digest('hex');
  fs.writeFileSync(alias + '.sha256', `${digest}  ${name}\n`);
  assert.throws(() => verifyAssets(directory, '1.0.0'), /differs from the versioned VSIX/);
});
