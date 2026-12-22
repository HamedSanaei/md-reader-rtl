'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { storeVersionFromSemver } = require('../lib/security');

const desktopRoot = path.resolve(__dirname, '..');
const baseConfig = require('../electron-builder.json');
const manifest = require('../package.json');

const identityName = process.env.MS_STORE_IDENTITY_NAME;
const publisher = process.env.MS_STORE_PUBLISHER;
const publisherDisplayName = process.env.MS_STORE_PUBLISHER_DISPLAY_NAME;
const applicationId = process.env.MS_STORE_APPLICATION_ID || 'MdReaderRTL';
const outputDir = process.env.MS_STORE_APPX_OUT_DIR || null;

const missing = [];
if (!identityName) missing.push('MS_STORE_IDENTITY_NAME');
if (!publisher) missing.push('MS_STORE_PUBLISHER');
if (!publisherDisplayName) missing.push('MS_STORE_PUBLISHER_DISPLAY_NAME');

if (missing.length) {
  console.error(
    'Cannot build Microsoft Store AppX without real Partner Center identity.\n' +
    `Missing environment variables: ${missing.join(', ')}.\n` +
    'Do not use placeholder publisher values. Obtain Package/Identity/Name, Package/Identity/Publisher, ' +
    'and Package/Properties/PublisherDisplayName from Microsoft Partner Center (Product management -> Product Identity).'
  );
  process.exitCode = 1;
  return;
}

if (!/^CN=/i.test(publisher)) {
  console.error(`MS_STORE_PUBLISHER must be a Partner Center publisher distinguished name starting with "CN=" (received: ${publisher}).`);
  process.exitCode = 1;
  return;
}

const storeVersion = storeVersionFromSemver(manifest.version);

execFileSync(process.execPath, [path.join(__dirname, 'prepare-assets.js')], {
  cwd: desktopRoot,
  stdio: 'inherit',
});

const templatePath = path.join(desktopRoot, 'node_modules', 'app-builder-lib', 'templates', 'appx', 'appxmanifest.xml');
const templateXml = fs.readFileSync(templatePath, 'utf8');
const versionedManifest = templateXml.replace('Version="${version}"', `Version="${storeVersion}"`);
if (versionedManifest === templateXml) {
  throw new Error('Could not locate Version placeholder in electron-builder appxmanifest.xml template.');
}

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-appx-cfg-'));
const tempManifest = path.join(tempDir, 'appxmanifest.xml');
const tempConfig = path.join(tempDir, 'appx-builder.json');
try {
  fs.writeFileSync(tempManifest, versionedManifest, 'utf8');
  const appxConfig = {
    ...baseConfig,
    directories: {
      ...baseConfig.directories,
      output: outputDir || baseConfig.directories.output,
    },
    // Store AppX keeps standard MSIX/AppX FileTypeAssociation manifest declarations (managed safely by Windows Store).
    fileAssociations: [
      {
        ext: 'md',
        name: 'MdReaderRTLMarkdown',
        description: 'Md Reader RTL Markdown Document',
        role: 'Viewer',
        icon: 'build/icon.ico',
      },
      {
        ext: 'markdown',
        name: 'MdReaderRTLMarkdown',
        description: 'Md Reader RTL Markdown Document',
        role: 'Viewer',
        icon: 'build/icon.ico',
      },
    ],
    win: {
      ...baseConfig.win,
      target: [{ target: 'appx', arch: ['x64'] }],
    },
    appx: {
      applicationId,
      identityName,
      publisher,
      publisherDisplayName,
      displayName: 'Md Reader RTL',
      backgroundColor: '#172554',
      languages: ['en-US', 'fa-IR', 'ar-SA'],
      setBuildNumber: false,
      electronUpdaterAware: false,
      customManifestPath: tempManifest,
      artifactName: `MdReaderRTL-${manifest.version}-win-x64.appx`,
    },
    extraMetadata: {
      version: manifest.version,
    },
  };

  fs.writeFileSync(tempConfig, JSON.stringify(appxConfig, null, 2));
  const builderCli = path.join(desktopRoot, 'node_modules', 'electron-builder', 'cli.js');
  execFileSync(process.execPath, [builderCli, '--config', tempConfig, '--win', 'appx', '--x64'], {
    cwd: desktopRoot,
    stdio: 'inherit',
  });
  console.log(`Built Store AppX for product ${manifest.version} (Store package version ${storeVersion}).`);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
