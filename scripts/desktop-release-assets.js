'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const VSIX_PREFIX = 'md-reader-rtl-hs';
const VSIX_LATEST = `${VSIX_PREFIX}-latest.vsix`;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function checksum(contents, name) {
  return `${createHash('sha256').update(contents).digest('hex')}  ${name}\n`;
}

function installerName(version) {
  assert.match(version, VERSION, `Invalid release version: ${version}`);
  return `MdReaderRTL-${version}-win-x64-setup.exe`;
}

function appxName(version) {
  assert.match(version, VERSION, `Invalid release version: ${version}`);
  return `MdReaderRTL-${version}-win-x64.appx`;
}

function prepareInstallerAsset(source, directory, version) {
  const name = installerName(version);
  const bytes = fs.readFileSync(source);
  assert.ok(bytes.length > 2 && bytes[0] === 0x4d && bytes[1] === 0x5a, 'The Windows installer must be a non-empty PE executable');
  fs.mkdirSync(directory, { recursive: true });
  const output = path.join(directory, name);
  fs.writeFileSync(output, bytes, { flag: 'wx' });
  fs.writeFileSync(output + '.sha256', checksum(bytes, name), { flag: 'wx' });
  return name;
}

function verifyInstallerAsset(directory, version) {
  const name = installerName(version);
  const expected = [name, name + '.sha256'].sort();
  assert.deepEqual(fs.readdirSync(directory).sort(), expected, 'Unexpected desktop installer assets');
  const file = path.join(directory, name);
  const bytes = fs.readFileSync(file);
  assert.ok(bytes.length > 2 && bytes[0] === 0x4d && bytes[1] === 0x5a, `Invalid Windows installer binary: ${name}`);
  assert.equal(fs.readFileSync(file + '.sha256', 'utf8'), checksum(bytes, name), `Invalid checksum for ${name}`);
  return { name, bytes: bytes.length };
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
  const expected = [name, name + '.sha256'].sort();
  assert.deepEqual(fs.readdirSync(directory).sort(), expected, 'Unexpected AppX artifact files');
  const file = path.join(directory, name);
  const bytes = fs.readFileSync(file);
  assert.ok(bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b, `Invalid AppX archive: ${name}`);
  assert.equal(fs.readFileSync(file + '.sha256', 'utf8'), checksum(bytes, name), `Invalid checksum for ${name}`);
  return { name, bytes: bytes.length };
}

function verifyCombinedRelease(directory, version) {
  const match = VERSION.exec(version);
  assert.ok(match, `Invalid release version: ${version}`);
  const prerelease = Boolean(match[1]);
  const vsixVersioned = `${VSIX_PREFIX}-${version}.vsix`;
  const vsixNames = prerelease ? [vsixVersioned] : [vsixVersioned, VSIX_LATEST];
  const exeName = installerName(version);
  const expected = [...vsixNames, exeName].flatMap((name) => [name, name + '.sha256']).sort();
  const actual = fs.readdirSync(directory).sort();
  assert.deepEqual(actual, expected, 'Unexpected or incomplete combined release assets');

  let firstVsix = null;
  for (const name of vsixNames) {
    const file = path.join(directory, name);
    const bytes = fs.readFileSync(file);
    assert.ok(bytes.length > 0, `Empty VSIX: ${name}`);
    assert.equal(fs.readFileSync(file + '.sha256', 'utf8'), checksum(bytes, name), `Invalid checksum for ${name}`);
    if (firstVsix) assert.ok(firstVsix.equals(bytes), 'The latest VSIX differs from the versioned VSIX');
    firstVsix = bytes;
  }

  const exeFile = path.join(directory, exeName);
  const exeBytes = fs.readFileSync(exeFile);
  assert.ok(exeBytes.length > 2 && exeBytes[0] === 0x4d && exeBytes[1] === 0x5a, `Invalid installer: ${exeName}`);
  assert.equal(fs.readFileSync(exeFile + '.sha256', 'utf8'), checksum(exeBytes, exeName), `Invalid checksum for ${exeName}`);

  return { prerelease, vsixNames, exeName };
}

if (require.main === module) {
  const { version } = require('../package.json');
  const [command, first, second] = process.argv.slice(2);
  if (command === 'prepare-installer') {
    prepareInstallerAsset(first, second, version);
  } else if (command === 'verify-installer') {
    verifyInstallerAsset(first, version);
  } else if (command === 'prepare-appx') {
    prepareAppxArtifact(first, second, version);
  } else if (command === 'verify-appx') {
    verifyAppxArtifact(first, version);
  } else {
    assert.equal(command, 'verify-release', 'Expected prepare-installer, verify-installer, prepare-appx, verify-appx, or verify-release');
    console.log(verifyCombinedRelease(first, version).prerelease ? 'prerelease' : 'stable');
  }
}

module.exports = {
  appxName,
  installerName,
  prepareAppxArtifact,
  prepareInstallerAsset,
  verifyAppxArtifact,
  verifyCombinedRelease,
  verifyInstallerAsset,
};
