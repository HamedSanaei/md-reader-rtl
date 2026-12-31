'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { version } = require('../package.json');
const rootManifest = require('../../package.json');

const desktopRoot = path.resolve(__dirname, '..');
const releaseDir = path.join(desktopRoot, 'release');

function main() {
  if (version !== rootManifest.version) {
    throw new Error(`Version mismatch: desktop=${version} root=${rootManifest.version}`);
  }
  if (process.platform !== 'linux') {
    throw new Error(`Linux packaging must run on Linux (current platform: ${process.platform})`);
  }

  execFileSync(process.execPath, [path.join(__dirname, 'prepare-assets.js')], {
    cwd: desktopRoot,
    stdio: 'inherit',
  });

  const builderBin = path.join(desktopRoot, 'node_modules', '.bin', 'electron-builder');
  execFileSync(builderBin, ['--config', 'electron-builder.json', '--linux', 'deb', 'pacman', '--x64'], {
    cwd: desktopRoot,
    stdio: 'inherit',
  });

  const expected = [
    `MdReaderRTL-${version}-linux-x64.deb`,
    `MdReaderRTL-${version}-linux-x64.pacman`,
  ];
  for (const name of expected) {
    const filePath = path.join(releaseDir, name);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing expected Linux package: ${filePath}`);
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0) {
      throw new Error(`Invalid or empty Linux package: ${filePath}`);
    }
    console.log(`Built ${name} (${stat.size} bytes)`);
  }
}

try {
  main();
} catch (error) {
  console.error(error.message || error);
  process.exitCode = 1;
}
