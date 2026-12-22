'use strict';
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PREFIX = 'md-reader-rtl-hs';
const LATEST = `${PREFIX}-latest.vsix`;
const VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

function releasePlan(version) {
  const match = VERSION.exec(version);
  assert.ok(match, `Invalid release version: ${version}`);
  const versioned = `${PREFIX}-${version}.vsix`;
  const prerelease = Boolean(match[1]);
  return { prerelease, packages: prerelease ? [versioned] : [versioned, LATEST] };
}

function checksum(contents, name) {
  return `${createHash('sha256').update(contents).digest('hex')}  ${name}\n`;
}

function prepareAssets(source, directory, version) {
  const { packages } = releasePlan(version);
  const bytes = fs.readFileSync(source);
  assert.ok(bytes.length, 'The VSIX is empty');
  fs.mkdirSync(directory, { recursive: true });
  for (const name of packages) {
    const output = path.join(directory, name);
    fs.writeFileSync(output, bytes, { flag: 'wx' });
    fs.writeFileSync(output + '.sha256', checksum(bytes, name), { flag: 'wx' });
  }
}

function verifyAssets(directory, version) {
  const plan = releasePlan(version);
  const filenames = plan.packages.flatMap((name) => [name, name + '.sha256']).sort();
  assert.deepEqual(fs.readdirSync(directory).sort(), filenames, 'Unexpected release assets');
  let versioned;
  for (const name of plan.packages) {
    const file = path.join(directory, name);
    const bytes = fs.readFileSync(file);
    assert.ok(bytes.length, `Empty VSIX: ${name}`);
    assert.equal(fs.readFileSync(file + '.sha256', 'utf8'), checksum(bytes, name), `Invalid checksum for ${name}`);
    if (versioned) assert.ok(versioned.equals(bytes), 'The latest VSIX differs from the versioned VSIX');
    versioned = bytes;
  }
  return plan;
}

if (require.main === module) {
  const { version } = require('../package.json');
  const [command, first, second] = process.argv.slice(2);
  if (command === 'prepare') {
    prepareAssets(first, second, version);
  } else {
    assert.equal(command, 'verify', 'Expected prepare or verify');
    console.log(verifyAssets(first, version).prerelease ? 'prerelease' : 'stable');
  }
}

module.exports = { VERSION, checksum, prepareAssets, releasePlan, verifyAssets };
