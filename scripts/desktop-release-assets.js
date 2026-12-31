'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { VERSION, checksum, releasePlan } = require('./release-assets');
const LATEST_INSTALLER = 'MdReaderRTL-latest-win-x64-setup.exe';

function installerName(version) {
  assert.match(version, VERSION, `Invalid release version: ${version}`);
  return `MdReaderRTL-${version}-win-x64-setup.exe`;
}

function appxName(version) {
  assert.match(version, VERSION, `Invalid release version: ${version}`);
  return `MdReaderRTL-${version}-win-x64.appx`;
}

function debName(version) {
  assert.match(version, VERSION, `Invalid release version: ${version}`);
  return `MdReaderRTL-${version}-linux-x64.deb`;
}

function pacmanName(version) {
  assert.match(version, VERSION, `Invalid release version: ${version}`);
  return `MdReaderRTL-${version}-linux-x64.pacman`;
}

function linuxPackageNames(version) {
  return [debName(version), pacmanName(version)];
}

function assertPeExecutable(bytes, label) {
  assert.ok(bytes.length > 2 && bytes[0] === 0x4d && bytes[1] === 0x5a, label);
}

function assertDebArchive(bytes, label) {
  const magic = bytes.subarray(0, 8).toString('ascii');
  assert.ok(
    bytes.length >= 24 && magic === '!<arch>\n' && bytes.includes(Buffer.from('debian-binary')),
    label
  );
}

function assertPacmanArchive(bytes, label) {
  const isXz = bytes.length >= 16 &&
    bytes[0] === 0xfd && bytes[1] === 0x37 && bytes[2] === 0x7a &&
    bytes[3] === 0x58 && bytes[4] === 0x5a && bytes[5] === 0x00;
  const isZstd = bytes.length >= 16 &&
    bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;
  assert.ok(isXz || isZstd, label);
}

function installerNames(version) {
  const name = installerName(version);
  return releasePlan(version).prerelease ? [name] : [name, LATEST_INSTALLER];
}

function installerFiles(names) {
  return names.flatMap((name) => [name, name + '.sha256']);
}

function prepareInstallerAsset(source, directory, version) {
  const names = installerNames(version);
  const bytes = fs.readFileSync(source);
  assertPeExecutable(bytes, 'The Windows installer must be a non-empty PE executable');
  fs.mkdirSync(directory, { recursive: true });
  for (const name of names) {
    const output = path.join(directory, name);
    fs.writeFileSync(output, bytes, { flag: 'wx' });
    fs.writeFileSync(output + '.sha256', checksum(bytes, name), { flag: 'wx' });
  }
  return names[0];
}

function checkedInstaller(directory, name) {
  const file = path.join(directory, name);
  const bytes = fs.readFileSync(file);
  assertPeExecutable(bytes, `Invalid Windows installer binary: ${name}`);
  assert.equal(fs.readFileSync(file + '.sha256', 'utf8'), checksum(bytes, name), `Invalid checksum for ${name}`);
  return bytes;
}

function verifyInstallers(directory, [name, alias]) {
  const bytes = checkedInstaller(directory, name);
  if (alias) {
    assert.ok(bytes.equals(checkedInstaller(directory, alias)), 'The latest installer differs from the versioned installer');
  }
  return { name, bytes: bytes.length };
}

function verifyInstallerAsset(directory, version) {
  const names = installerNames(version);
  assert.deepEqual(fs.readdirSync(directory).sort(), installerFiles(names).sort(), 'Unexpected desktop installer assets');
  return verifyInstallers(directory, names);
}

function prepareLinuxAssets(debSource, pacmanSource, directory, version) {
  const deb = debName(version);
  const pacman = pacmanName(version);
  const debBytes = fs.readFileSync(debSource);
  const pacmanBytes = fs.readFileSync(pacmanSource);
  assertDebArchive(debBytes, 'The Debian package must be a valid .deb ar archive');
  assertPacmanArchive(pacmanBytes, 'The Arch Linux package must be a valid compressed pacman archive');
  fs.mkdirSync(directory, { recursive: true });
  for (const [name, bytes] of [[deb, debBytes], [pacman, pacmanBytes]]) {
    const output = path.join(directory, name);
    fs.writeFileSync(output, bytes, { flag: 'wx' });
    fs.writeFileSync(output + '.sha256', checksum(bytes, name), { flag: 'wx' });
  }
  return { deb, pacman };
}

function inspectLinuxPackageMetadata(debPath, pacmanPath, version) {
  assert.match(version, VERSION, `Invalid release version: ${version}`);
  const expectedDebVersion = version.replace(/-/g, '~');
  const expectedPacmanVersion = version.replace(/-/g, '_');

  const debField = (field) => execFileSync('dpkg-deb', ['-f', debPath, field], { encoding: 'utf8' }).trim();
  assert.equal(debField('Package'), 'md-reader-rtl', 'Unexpected Debian Package name');
  assert.equal(debField('Architecture'), 'amd64', 'Unexpected Debian Architecture');
  assert.equal(debField('Version'), expectedDebVersion, 'Unexpected Debian Version');
  assert.ok(debField('Maintainer').length > 0, 'Missing Debian Maintainer');
  assert.ok(debField('Depends').length > 0, 'Missing Debian Depends');
  const debContents = execFileSync('dpkg-deb', ['-c', debPath], { encoding: 'utf8' });
  for (const required of [
    'usr/share/applications/md-reader-rtl.desktop',
    'usr/share/mime/packages/md-reader-rtl.xml',
    'opt/Md Reader RTL/md-reader-rtl',
  ]) {
    assert.ok(debContents.includes(required), `Debian package missing ${required}`);
  }
  assert.match(debContents, /usr\/share\/icons\/hicolor\/\d+x\d+\/apps\/md-reader-rtl\.png/, 'Debian package missing hicolor icon');

  const pkginfo = execFileSync('tar', ['-xJf', pacmanPath, '-O', '.PKGINFO'], { encoding: 'utf8' });
  assert.match(pkginfo, /^pkgname = md-reader-rtl$/m, 'Unexpected Arch pkgname');
  assert.match(pkginfo, /^arch = x86_64$/m, 'Unexpected Arch architecture');
  assert.match(pkginfo, new RegExp(`^pkgver = ${expectedPacmanVersion.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-`, 'm'), 'Unexpected Arch pkgver');
  assert.match(pkginfo, /^depend = gtk3$/m, 'Arch package missing gtk3 dependency');
  assert.doesNotMatch(pkginfo, /^depend = http-parser$/m, 'Arch package must not depend on removed http-parser');
  const pacmanContents = execFileSync('tar', ['-tJf', pacmanPath], { encoding: 'utf8' });
  for (const required of [
    'usr/share/applications/md-reader-rtl.desktop',
    'usr/share/mime/packages/md-reader-rtl.xml',
    'opt/Md Reader RTL/md-reader-rtl',
  ]) {
    assert.ok(pacmanContents.includes(required), `Arch package missing ${required}`);
  }
  assert.match(pacmanContents, /usr\/share\/icons\/hicolor\/\d+x\d+\/apps\/md-reader-rtl\.png/, 'Arch package missing hicolor icon');
}

function verifyLinuxPackages(directory, [deb, pacman], { inspect = false, version } = {}) {
  const debFile = path.join(directory, deb);
  const pacmanFile = path.join(directory, pacman);
  const debBytes = fs.readFileSync(debFile);
  const pacmanBytes = fs.readFileSync(pacmanFile);
  assertDebArchive(debBytes, `Invalid Debian package binary: ${deb}`);
  assertPacmanArchive(pacmanBytes, `Invalid Arch Linux package binary: ${pacman}`);
  assert.equal(fs.readFileSync(debFile + '.sha256', 'utf8'), checksum(debBytes, deb), `Invalid checksum for ${deb}`);
  assert.equal(fs.readFileSync(pacmanFile + '.sha256', 'utf8'), checksum(pacmanBytes, pacman), `Invalid checksum for ${pacman}`);
  if (inspect) {
    inspectLinuxPackageMetadata(debFile, pacmanFile, version);
  }
  return {
    deb: { name: deb, bytes: debBytes.length },
    pacman: { name: pacman, bytes: pacmanBytes.length },
  };
}

function verifyLinuxAssets(directory, version, { inspect = false } = {}) {
  const names = linuxPackageNames(version);
  assert.deepEqual(fs.readdirSync(directory).sort(), installerFiles(names).sort(), 'Unexpected Linux release assets');
  return verifyLinuxPackages(directory, names, { inspect, version });
}

function prepareAppxArtifact(source, directory, version) {
  const name = appxName(version);
  const bytes = fs.readFileSync(source);
  assert.ok(bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b, 'The AppX package must be a non-empty ZIP/AppX archive');
  fs.mkdirSync(directory, { recursive: true });
  const output = path.join(directory, name);
  fs.writeFileSync(output, bytes, { flag: 'wx' });
  fs.writeFileSync(output + '.sha256', checksum(bytes, name), { flag: 'wx' });
  return name;
}

function verifyAppxArtifact(directory, version) {
  const name = appxName(version);
  assert.deepEqual(fs.readdirSync(directory).sort(), [name, name + '.sha256'].sort(), 'Unexpected AppX artifact files');
  const file = path.join(directory, name);
  const bytes = fs.readFileSync(file);
  assert.ok(bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b, `Invalid AppX archive: ${name}`);
  assert.equal(fs.readFileSync(file + '.sha256', 'utf8'), checksum(bytes, name), `Invalid checksum for ${name}`);
  return { name, bytes: bytes.length };
}

function verifyCombinedRelease(directory, version) {
  const { prerelease, packages: vsixNames } = releasePlan(version);
  const exeNames = installerNames(version);
  const linuxNames = linuxPackageNames(version);
  const expected = [
    ...vsixNames.flatMap((name) => [name, name + '.sha256']),
    ...installerFiles(exeNames),
    ...installerFiles(linuxNames),
  ].sort();
  assert.deepEqual(fs.readdirSync(directory).sort(), expected, 'Unexpected or incomplete combined release assets');

  let firstVsix = null;
  for (const name of vsixNames) {
    const file = path.join(directory, name);
    const bytes = fs.readFileSync(file);
    assert.ok(bytes.length > 0, `Empty VSIX: ${name}`);
    assert.equal(fs.readFileSync(file + '.sha256', 'utf8'), checksum(bytes, name), `Invalid checksum for ${name}`);
    if (firstVsix) assert.ok(firstVsix.equals(bytes), 'The latest VSIX differs from the versioned VSIX');
    firstVsix = bytes;
  }

  verifyInstallers(directory, exeNames);
  const linux = verifyLinuxPackages(directory, linuxNames);
  return {
    prerelease,
    vsixNames,
    exeName: exeNames[0],
    debName: linux.deb.name,
    pacmanName: linux.pacman.name,
  };
}

if (require.main === module) {
  const { version } = require('../package.json');
  const [command, ...args] = process.argv.slice(2);
  if (command === 'prepare-installer') {
    prepareInstallerAsset(args[0], args[1], version);
  } else if (command === 'verify-installer') {
    verifyInstallerAsset(args[0], version);
  } else if (command === 'prepare-linux') {
    prepareLinuxAssets(args[0], args[1], args[2], version);
  } else if (command === 'verify-linux') {
    verifyLinuxAssets(args[0], version, { inspect: args.includes('--inspect') });
  } else if (command === 'prepare-appx') {
    prepareAppxArtifact(args[0], args[1], version);
  } else if (command === 'verify-appx') {
    verifyAppxArtifact(args[0], version);
  } else {
    assert.equal(
      command,
      'verify-release',
      'Expected prepare-installer, verify-installer, prepare-linux, verify-linux, prepare-appx, verify-appx, or verify-release'
    );
    console.log(verifyCombinedRelease(args[0], version).prerelease ? 'prerelease' : 'stable');
  }
}

module.exports = {
  appxName,
  debName,
  inspectLinuxPackageMetadata,
  installerName,
  linuxPackageNames,
  pacmanName,
  prepareAppxArtifact,
  prepareInstallerAsset,
  prepareLinuxAssets,
  verifyAppxArtifact,
  verifyCombinedRelease,
  verifyInstallerAsset,
  verifyLinuxAssets,
};
