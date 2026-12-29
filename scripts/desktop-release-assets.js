'use strict';
const assert = require('node:assert/strict');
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

function assertPeExecutable(bytes, label) {
  assert.ok(bytes.length > 2 && bytes[0] === 0x4d && bytes[1] === 0x5a, label);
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
  const expected = [...vsixNames.flatMap((name) => [name, name + '.sha256']), ...installerFiles(exeNames)].sort();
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
  return { prerelease, vsixNames, exeName: exeNames[0] };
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
