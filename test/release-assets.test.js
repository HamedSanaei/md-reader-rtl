'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { prepareAssets, verifyAssets } = require('../scripts/release-assets');
const {
  prepareAppxArtifact,
  prepareInstallerAsset,
  verifyAppxArtifact,
  verifyCombinedRelease,
  verifyInstallerAsset,
} = require('../scripts/desktop-release-assets');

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

test('combined release verification checks VSIX + Windows installer and rejects unsigned AppX leaks', (t) => {
  const { source: vsixSource, directory } = fixture(t);
  const exeSource = path.join(path.dirname(vsixSource), 'setup.exe');
  const appxSource = path.join(path.dirname(vsixSource), 'store.appx');
  const appxDir = path.join(path.dirname(vsixSource), 'store-artifact');
  const installerDir = path.join(path.dirname(vsixSource), 'installer-only');
  fs.writeFileSync(exeSource, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]));
  fs.writeFileSync(appxSource, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14]));

  prepareInstallerAsset(exeSource, installerDir, '0.2.4');
  assert.equal(verifyInstallerAsset(installerDir, '0.2.4').name, 'MdReaderRTL-0.2.4-win-x64-setup.exe');

  prepareAppxArtifact(appxSource, appxDir, '0.2.4');
  assert.equal(verifyAppxArtifact(appxDir, '0.2.4').name, 'MdReaderRTL-0.2.4-win-x64.appx');

  prepareAssets(vsixSource, directory, '0.2.4');
  prepareInstallerAsset(exeSource, directory, '0.2.4');
  const combined = verifyCombinedRelease(directory, '0.2.4');
  assert.equal(combined.prerelease, false);
  assert.deepEqual(combined.vsixNames, ['md-reader-rtl-hs-0.2.4.vsix', 'md-reader-rtl-hs-latest.vsix']);
  assert.equal(combined.exeName, 'MdReaderRTL-0.2.4-win-x64-setup.exe');

  // Public release directory must never accept an AppX file.
  fs.copyFileSync(appxSource, path.join(directory, 'MdReaderRTL-0.2.4-win-x64.appx'));
  assert.throws(() => verifyCombinedRelease(directory, '0.2.4'), /Unexpected or incomplete combined release assets/);
});

test('stable installer alias has the same bytes and its own checksum while prereleases omit it', (t) => {
  const { source, directory } = fixture(t);
  const bytes = Buffer.from([0x4d, 0x5a, 0, 1]);
  fs.writeFileSync(source, bytes);
  const alias = 'MdReaderRTL-latest-win-x64-setup.exe';
  const aliasFile = path.join(directory, alias);
  const hash = createHash('sha256').update(bytes).digest('hex');
  prepareInstallerAsset(source, directory, '1.0.0');
  assert.deepEqual(fs.readFileSync(aliasFile), bytes);
  assert.equal(fs.readFileSync(aliasFile + '.sha256', 'utf8'), `${hash}  ${alias}\n`);
  const wrong = Buffer.from([0x4d, 0x5a, 0, 2]);
  fs.writeFileSync(aliasFile, wrong);
  assert.throws(() => verifyInstallerAsset(directory, '1.0.0'), /Invalid checksum/);
  fs.writeFileSync(aliasFile + '.sha256', `${createHash('sha256').update(wrong).digest('hex')}  ${alias}\n`);
  assert.throws(() => verifyInstallerAsset(directory, '1.0.0'), /differs from the versioned installer/);
  const prerelease = directory + '-rc';
  prepareAssets(source, prerelease, '1.0.0-rc.1');
  prepareInstallerAsset(source, prerelease, '1.0.0-rc.1');
  assert.equal(verifyCombinedRelease(prerelease, '1.0.0-rc.1').prerelease, true);
  assert.equal(fs.existsSync(path.join(prerelease, alias)), false);
  fs.copyFileSync(source, path.join(prerelease, alias));
  assert.throws(() => verifyCombinedRelease(prerelease, '1.0.0-rc.1'), /Unexpected or incomplete/);
});
