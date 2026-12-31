'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { prepareAssets, verifyAssets } = require('../scripts/release-assets');
const {
  debName,
  pacmanName,
  prepareAppxArtifact,
  prepareInstallerAsset,
  prepareLinuxAssets,
  verifyAppxArtifact,
  verifyCombinedRelease,
  verifyInstallerAsset,
  verifyLinuxAssets,
} = require('../scripts/desktop-release-assets');

const FAKE_DEB = Buffer.concat([Buffer.from('!<arch>\n'), Buffer.from('debian-binary/  0           0     0     100644  4         `\n2.0\n')]);
const FAKE_PACMAN = Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00, 0x00, 0x04, 0xe6, 0xd6, 0xb4, 0x46, 0x02, 0x00, 0x21, 0x01]);

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, 'build.vsix');
  const binary = Buffer.from([0, 5, 250, 255, 10]);
  fs.writeFileSync(source, binary);
  const debSource = path.join(root, 'build.deb');
  const pacmanSource = path.join(root, 'build.pacman');
  fs.writeFileSync(debSource, FAKE_DEB);
  fs.writeFileSync(pacmanSource, FAKE_PACMAN);
  return { source, binary, debSource, pacmanSource, directory: path.join(root, 'publish') };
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

test('Linux release assets stage versioned deb and pacman packages with SHA-256 and reject bad archives or extra aliases', (t) => {
  const { debSource, pacmanSource, directory } = fixture(t);
  const linuxDir = directory + '-linux';
  const staged = prepareLinuxAssets(debSource, pacmanSource, linuxDir, '0.3.0');
  assert.equal(staged.deb, debName('0.3.0'));
  assert.equal(staged.pacman, pacmanName('0.3.0'));
  assert.deepEqual(fs.readdirSync(linuxDir).sort(), [
    'MdReaderRTL-0.3.0-linux-x64.deb',
    'MdReaderRTL-0.3.0-linux-x64.deb.sha256',
    'MdReaderRTL-0.3.0-linux-x64.pacman',
    'MdReaderRTL-0.3.0-linux-x64.pacman.sha256',
  ]);
  const verified = verifyLinuxAssets(linuxDir, '0.3.0');
  assert.equal(verified.deb.name, 'MdReaderRTL-0.3.0-linux-x64.deb');
  assert.equal(verified.pacman.name, 'MdReaderRTL-0.3.0-linux-x64.pacman');

  const debDigest = createHash('sha256').update(FAKE_DEB).digest('hex');
  const pacDigest = createHash('sha256').update(FAKE_PACMAN).digest('hex');
  assert.equal(
    fs.readFileSync(path.join(linuxDir, 'MdReaderRTL-0.3.0-linux-x64.deb.sha256'), 'utf8'),
    `${debDigest}  MdReaderRTL-0.3.0-linux-x64.deb\n`
  );
  assert.equal(
    fs.readFileSync(path.join(linuxDir, 'MdReaderRTL-0.3.0-linux-x64.pacman.sha256'), 'utf8'),
    `${pacDigest}  MdReaderRTL-0.3.0-linux-x64.pacman\n`
  );

  // Corrupted checksum fails verification.
  fs.writeFileSync(path.join(linuxDir, 'MdReaderRTL-0.3.0-linux-x64.pacman.sha256'), '0'.repeat(64) + '  MdReaderRTL-0.3.0-linux-x64.pacman\n');
  assert.throws(() => verifyLinuxAssets(linuxDir, '0.3.0'), /Invalid checksum/);

  // Unexpected latest alias fails verification.
  fs.writeFileSync(path.join(linuxDir, 'MdReaderRTL-0.3.0-linux-x64.pacman.sha256'), `${pacDigest}  MdReaderRTL-0.3.0-linux-x64.pacman\n`);
  fs.copyFileSync(debSource, path.join(linuxDir, 'MdReaderRTL-latest-linux-x64.deb'));
  assert.throws(() => verifyLinuxAssets(linuxDir, '0.3.0'), /Unexpected Linux release assets/);

  // Non-deb / non-pacman inputs are rejected upfront.
  const badFile = path.join(path.dirname(debSource), 'not-a-package.bin');
  fs.writeFileSync(badFile, Buffer.from('plain text'));
  assert.throws(() => prepareLinuxAssets(badFile, pacmanSource, directory + '-bad1', '0.3.0'), /valid \.deb/);
  assert.throws(() => prepareLinuxAssets(debSource, badFile, directory + '-bad2', '0.3.0'), /valid compressed pacman/);
});

test('combined release verification checks VSIX + Windows installer + Linux deb/pacman and rejects unsigned AppX leaks', (t) => {
  const { source: vsixSource, debSource, pacmanSource, directory } = fixture(t);
  const exeSource = path.join(path.dirname(vsixSource), 'setup.exe');
  const appxSource = path.join(path.dirname(vsixSource), 'store.appx');
  const appxDir = path.join(path.dirname(vsixSource), 'store-artifact');
  const installerDir = path.join(path.dirname(vsixSource), 'installer-only');
  fs.writeFileSync(exeSource, Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03]));
  fs.writeFileSync(appxSource, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14]));

  prepareInstallerAsset(exeSource, installerDir, '0.3.0');
  assert.equal(verifyInstallerAsset(installerDir, '0.3.0').name, 'MdReaderRTL-0.3.0-win-x64-setup.exe');

  prepareAppxArtifact(appxSource, appxDir, '0.3.0');
  assert.equal(verifyAppxArtifact(appxDir, '0.3.0').name, 'MdReaderRTL-0.3.0-win-x64.appx');

  prepareAssets(vsixSource, directory, '0.3.0');
  prepareInstallerAsset(exeSource, directory, '0.3.0');
  // Missing Linux assets must fail combined release verification.
  assert.throws(() => verifyCombinedRelease(directory, '0.3.0'), /Unexpected or incomplete combined release assets/);

  prepareLinuxAssets(debSource, pacmanSource, directory, '0.3.0');
  const combined = verifyCombinedRelease(directory, '0.3.0');
  assert.equal(combined.prerelease, false);
  assert.deepEqual(combined.vsixNames, ['md-reader-rtl-hs-0.3.0.vsix', 'md-reader-rtl-hs-latest.vsix']);
  assert.equal(combined.exeName, 'MdReaderRTL-0.3.0-win-x64-setup.exe');
  assert.equal(combined.debName, 'MdReaderRTL-0.3.0-linux-x64.deb');
  assert.equal(combined.pacmanName, 'MdReaderRTL-0.3.0-linux-x64.pacman');

  // Public release directory must never accept an AppX file.
  fs.copyFileSync(appxSource, path.join(directory, 'MdReaderRTL-0.3.0-win-x64.appx'));
  assert.throws(() => verifyCombinedRelease(directory, '0.3.0'), /Unexpected or incomplete combined release assets/);
});

test('stable installer alias has the same bytes and its own checksum while prereleases omit it', (t) => {
  const { source, debSource, pacmanSource, directory } = fixture(t);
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
  prepareLinuxAssets(debSource, pacmanSource, prerelease, '1.0.0-rc.1');
  assert.equal(verifyCombinedRelease(prerelease, '1.0.0-rc.1').prerelease, true);
  assert.equal(fs.existsSync(path.join(prerelease, alias)), false);
  fs.copyFileSync(source, path.join(prerelease, alias));
  assert.throws(() => verifyCombinedRelease(prerelease, '1.0.0-rc.1'), /Unexpected or incomplete/);
});
