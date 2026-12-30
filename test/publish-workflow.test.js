'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Zip = require('adm-zip');
const { checksum, prepareAssets } = require('../scripts/release-assets');
const {
  EXTENSION_ID,
  EXTENSION_NAME,
  PUBLISHER,
  formatStepSummary,
  parseTag,
  publishVerifiedPackage,
  releaseOutputSummary,
  sha256Hex,
  validateReleaseMetadata,
  validateTarget,
  verifyDownloadedVsix,
} = require('../scripts/publish-extension');

const ROOT = path.resolve(__dirname, '..');
const RELEASE_YML = fs.readFileSync(path.join(ROOT, '.github/workflows/release.yml'), 'utf8');
const PUBLISH_YML = fs.readFileSync(path.join(ROOT, '.github/workflows/publish.yml'), 'utf8');
const README = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const PUBLISHING_DOC = fs.readFileSync(path.join(ROOT, 'docs/PUBLISHING.md'), 'utf8');

function createTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-publish-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeMinimalVsix(filePath, { publisher = PUBLISHER, name = EXTENSION_NAME, version = '0.3.0' } = {}) {
  const zip = new Zip();
  zip.addFile(
    'extension/package.json',
    Buffer.from(JSON.stringify({
      name,
      publisher,
      displayName: 'Md Reader RTL',
      version,
      icon: 'media/icon.png',
      contributes: { customEditors: [{ viewType: 'mdReaderRtl.viewer' }] },
    }), 'utf8')
  );
  zip.addFile(
    'extension.vsixmanifest',
    Buffer.from(
      `<PackageManifest><Metadata><Identity Publisher="${publisher}" Id="${name}" Version="${version}" /><DisplayName>Md Reader RTL</DisplayName></Metadata></PackageManifest>`,
      'utf8'
    )
  );
  zip.writeZip(filePath);
  return fs.readFileSync(filePath);
}

test('release.yml and publish.yml enforce strict gating, permissions, pinned SHAs, and safe concurrency', () => {
  // release.yml gates auto-publish strictly on validated stable tag push after release job succeeds.
  assert.match(RELEASE_YML, /outputs:\s*\n\s+channel:\s*\$\{\{\s*steps\.create-release\.outputs\.channel\s*\}\}/);
  assert.match(RELEASE_YML, /vsix_sha256:\s*\$\{\{\s*steps\.create-release\.outputs\.vsix_sha256\s*\}\}/);
  assert.match(RELEASE_YML, /publish-marketplace:/);
  assert.match(RELEASE_YML, /github\.event_name == 'push'/);
  assert.match(RELEASE_YML, /github\.ref_type == 'tag'/);
  assert.match(RELEASE_YML, /needs\.release\.outputs\.channel == 'stable'/);
  assert.match(RELEASE_YML, /github\.ref_name == format\('v\{0\}', needs\.release\.outputs\.version\)/);
  assert.match(RELEASE_YML, /needs:\s*\[release\]/);
  assert.match(RELEASE_YML, /uses:\s*\.\/\.github\/workflows\/publish\.yml/);
  assert.match(RELEASE_YML, /target:\s*marketplace/);
  assert.match(RELEASE_YML, /expected_sha256:\s*\$\{\{\s*needs\.release\.outputs\.vsix_sha256\s*\}\}/);
  assert.doesNotMatch(RELEASE_YML, /secrets:\s*inherit/);

  // Only publish-marketplace (and publish.yml's publish job) requests id-token: write.
  assert.equal((RELEASE_YML.match(/id-token:\s*write/g) || []).length, 1);
  assert.equal((PUBLISH_YML.match(/id-token:\s*write/g) || []).length, 1);

  // publish.yml supports both workflow_dispatch and workflow_call with matching inputs, pre-credential prepare job,
  // pinned commit checkout with persist-credentials: false, explicit --repo, and non-canceling concurrency.
  assert.match(PUBLISH_YML, /workflow_dispatch:/);
  assert.match(PUBLISH_YML, /workflow_call:/);
  assert.match(PUBLISH_YML, /\bprepare:/);
  assert.match(PUBLISH_YML, /needs:\s*\[prepare\]/);
  assert.match(PUBLISH_YML, /environment:\s*\$\{\{\s*inputs\.target\s*\}\}/);
  assert.match(PUBLISH_YML, /ref:\s*\$\{\{\s*needs\.prepare\.outputs\.commit_sha\s*\}\}/);
  assert.match(PUBLISH_YML, /persist-credentials:\s*false/);
  assert.match(PUBLISH_YML, /cancel-in-progress:\s*false/);
  assert.match(PUBLISH_YML, /concurrency:/);
  assert.match(PUBLISH_YML, /--repo/);
  assert.doesNotMatch(PUBLISH_YML, /secrets:\s*inherit/);

  // All external GitHub Actions in both workflows must be pinned to 40-char commit SHAs.
  for (const [label, content] of [['release.yml', RELEASE_YML], ['publish.yml', PUBLISH_YML]]) {
    const uses = [...content.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]);
    assert.ok(uses.length > 0, `${label} must reference actions`);
    for (const ref of uses) {
      if (ref.startsWith('./')) continue;
      assert.match(ref, /@[0-9a-f]{40}$/, `${label} action not pinned to full SHA: ${ref}`);
    }
    // Never directly interpolate ${{ inputs.* }} inside a run: block (prevent shell injection).
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const match = /^([ ]*)run:\s*\|/.exec(lines[i]);
      if (!match) continue;
      const baseIndent = match[1].length;
      const body = [];
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim() === '') { body.push(''); continue; }
        const indent = lines[j].match(/^([ ]*)/)[1].length;
        if (indent <= baseIndent) break;
        body.push(lines[j]);
      }
      assert.doesNotMatch(body.join('\n'), /\$\{\{\s*inputs\./, `${label} must pass inputs via env, not inline shell interpolation`);
    }
  }

  // Simulated gating evaluation mirrors release.yml's publish-marketplace `if:` expression.
  const shouldAutoPublish = ({ eventName, refType, refName, releaseStatus, channel, version }) =>
    releaseStatus === 'success' &&
    eventName === 'push' &&
    refType === 'tag' &&
    channel === 'stable' &&
    version !== '' &&
    refName === `v${version}`;

  assert.equal(shouldAutoPublish({ eventName: 'push', refType: 'tag', refName: 'v0.3.0', releaseStatus: 'success', channel: 'stable', version: '0.3.0' }), true);
  assert.equal(shouldAutoPublish({ eventName: 'push', refType: 'tag', refName: 'v0.3.0-rc.1', releaseStatus: 'success', channel: 'prerelease', version: '0.3.0-rc.1' }), false);
  assert.equal(shouldAutoPublish({ eventName: 'push', refType: 'branch', refName: 'main', releaseStatus: 'success', channel: 'stable', version: '0.3.0' }), false);
  assert.equal(shouldAutoPublish({ eventName: 'pull_request', refType: 'branch', refName: 'feature', releaseStatus: 'success', channel: 'stable', version: '0.3.0' }), false);
  assert.equal(shouldAutoPublish({ eventName: 'workflow_dispatch', refType: 'branch', refName: 'main', releaseStatus: 'success', channel: 'stable', version: '0.3.0' }), false);
  assert.equal(shouldAutoPublish({ eventName: 'push', refType: 'tag', refName: 'v0.3.1', releaseStatus: 'success', channel: 'stable', version: '0.3.0' }), false);
  assert.equal(shouldAutoPublish({ eventName: 'push', refType: 'tag', refName: 'v0.3.0', releaseStatus: 'failure', channel: 'stable', version: '0.3.0' }), false);
});

test('tag, target, release state, and main-ancestry checks reject invalid/unmerged/draft/prerelease inputs', () => {
  assert.equal(validateTarget('marketplace'), 'marketplace');
  assert.equal(validateTarget('open-vsx'), 'open-vsx');
  assert.throws(() => validateTarget('unknown-store'), /Unsupported publish target/);

  const stable = parseTag('v0.3.0', { requireStable: true });
  assert.equal(stable.channel, 'stable');
  assert.equal(stable.vsixName, 'md-reader-rtl-hs-0.3.0.vsix');

  assert.throws(() => parseTag('0.3.0'), /must start with "v"/);
  assert.throws(() => parseTag('v0.3'), /Invalid release tag version/);
  assert.throws(() => parseTag('v0.3.0-rc.1', { requireStable: true }), /Refusing to auto-publish prerelease/);
  assert.equal(parseTag('v0.3.0-rc.1', { requireStable: false }).channel, 'prerelease');

  const sha = 'a'.repeat(40);
  const validRelease = {
    tagName: 'v0.3.0',
    isDraft: false,
    isPrerelease: false,
    assets: [
      { name: 'md-reader-rtl-hs-0.3.0.vsix' },
      { name: 'md-reader-rtl-hs-0.3.0.vsix.sha256' },
    ],
  };
  assert.equal(validateReleaseMetadata({ tag: 'v0.3.0', release: validRelease, commitSha: sha, isMainAncestor: true, requireStable: true }).commitSha, sha);
  assert.throws(() => validateReleaseMetadata({ tag: 'v0.3.0', release: { ...validRelease, isDraft: true }, commitSha: sha, isMainAncestor: true }), /draft release/);
  assert.throws(() => validateReleaseMetadata({ tag: 'v0.3.0', release: { ...validRelease, isPrerelease: true }, commitSha: sha, isMainAncestor: true, requireStable: true }), /prerelease GitHub release/);
  assert.throws(() => validateReleaseMetadata({ tag: 'v0.3.0', release: validRelease, commitSha: sha, isMainAncestor: false }), /not an ancestor of main/);
  assert.throws(() => validateReleaseMetadata({ tag: 'v0.3.0', release: { ...validRelease, assets: [{ name: 'md-reader-rtl-hs-latest.vsix' }] }, commitSha: sha, isMainAncestor: true }), /missing required asset/);
});

test('verifyDownloadedVsix strictly validates checksum filename, digest, candidate digest, extra files, and package identity', (t) => {
  const dir = createTempDir(t);
  const vsixName = 'md-reader-rtl-hs-0.3.0.vsix';
  const vsixPath = path.join(dir, vsixName);
  const bytes = writeMinimalVsix(vsixPath, { version: '0.3.0' });
  const digest = sha256Hex(bytes);
  fs.writeFileSync(`${vsixPath}.sha256`, checksum(bytes, vsixName));

  // Passing case with strict checkVsix callback
  let checkedArgs = null;
  const verified = verifyDownloadedVsix({
    directory: dir,
    tag: 'v0.3.0',
    expectedSha256: digest,
    packageVersion: '0.3.0',
    requireStable: true,
    checkVsix: (file, ver) => { checkedArgs = [file, ver]; },
  });
  assert.equal(verified.sha256, digest);
  assert.deepEqual(checkedArgs, [vsixPath, '0.3.0']);

  // Package version mismatch rejected
  assert.throws(() => verifyDownloadedVsix({
    directory: dir, tag: 'v0.3.0', expectedSha256: digest, packageVersion: '0.2.9', checkVsix: () => {},
  }), /does not match tag/);

  // Candidate digest mismatch rejected
  assert.throws(() => verifyDownloadedVsix({
    directory: dir, tag: 'v0.3.0', expectedSha256: 'f'.repeat(64), packageVersion: '0.3.0', checkVsix: () => {},
  }), /verified release candidate digest/);

  // Mismatched checksum filename (valid hash, wrong filename) rejected
  fs.writeFileSync(`${vsixPath}.sha256`, `${digest}  md-reader-rtl-hs-latest.vsix\n`);
  assert.throws(() => verifyDownloadedVsix({
    directory: dir, tag: 'v0.3.0', expectedSha256: digest, packageVersion: '0.3.0', checkVsix: () => {},
  }), /does not strictly match/);

  // Restore valid checksum, add unexpected stray file -> rejected
  fs.writeFileSync(`${vsixPath}.sha256`, checksum(bytes, vsixName));
  fs.writeFileSync(path.join(dir, 'extra.vsix'), 'junk');
  assert.throws(() => verifyDownloadedVsix({
    directory: dir, tag: 'v0.3.0', expectedSha256: digest, packageVersion: '0.3.0', checkVsix: () => {},
  }), /Unexpected downloaded files/);
  fs.unlinkSync(path.join(dir, 'extra.vsix'));

  // Wrong publisher/version inside VSIX rejected by real scripts/check-vsix.js
  const badDir = createTempDir(t);
  const badPath = path.join(badDir, vsixName);
  const badBytes = writeMinimalVsix(badPath, { publisher: 'EvilPublisher', version: '0.3.0' });
  fs.writeFileSync(`${badPath}.sha256`, checksum(badBytes, vsixName));
  assert.throws(() => verifyDownloadedVsix({
    directory: badDir, tag: 'v0.3.0', packageVersion: '0.3.0',
  }), /VSIX verification failed/);

  // releaseOutputSummary extracts exact channel and digest from prepared release assets
  const assetDir = createTempDir(t);
  prepareAssets(vsixPath, assetDir, '0.3.0');
  assert.deepEqual(releaseOutputSummary(assetDir, '0.3.0'), {
    channel: 'stable',
    version: '0.3.0',
    vsixName,
    vsixSha256: digest,
  });
});

test('publishVerifiedPackage handles OIDC, Azure fallback, already-published, mismatch, network/auth errors, and retries', async () => {
  const sha = '1'.repeat(64);
  const otherSha = '2'.repeat(64);
  const vsixPath = '/tmp/md-reader-rtl-hs-0.3.0.vsix';

  // 1. Fresh Marketplace publish via OIDC
  const oidcCalls = [];
  let published = false;
  const oidcResult = await publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: {},
    runCommand: (cmd, args) => {
      oidcCalls.push(args);
      if (args.includes('show')) {
        return {
          status: 0,
          stdout: JSON.stringify({
            publisher: { publisherName: PUBLISHER },
            extensionName: EXTENSION_NAME,
            versions: published ? [{ version: '0.3.0' }, { version: '0.2.4' }] : [{ version: '0.2.4' }],
          }),
          stderr: '',
        };
      }
      published = true;
      return { status: 0, stdout: 'DONE', stderr: '' };
    },
  });
  assert.equal(oidcResult.status, 'published');
  assert.equal(oidcResult.authMode, 'oidc');
  assert.equal(oidcResult.listingVisible, true);
  assert.ok(oidcCalls.some((args) => args.includes('--oidc') && args.includes('--packagePath') && args.includes(vsixPath)));

  // 2. Azure credential fallback requires CLIENT_ID and TENANT_ID when CLIENT_SECRET is set
  await assert.rejects(() => publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: { AZURE_CLIENT_SECRET: 'secret-only' },
    runCommand: () => ({
      status: 0,
      stdout: JSON.stringify({ publisher: { publisherName: PUBLISHER }, extensionName: EXTENSION_NAME, versions: [] }),
      stderr: '',
    }),
  }), /AZURE_CLIENT_ID and AZURE_TENANT_ID/);

  const azureCalls = [];
  const azureResult = await publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: { AZURE_CLIENT_ID: 'cid', AZURE_TENANT_ID: 'tid', AZURE_CLIENT_SECRET: 'sec' },
    runCommand: (_cmd, args) => {
      azureCalls.push(args);
      if (args.includes('show')) {
        return { status: 0, stdout: JSON.stringify({ publisher: { publisherName: PUBLISHER }, extensionName: EXTENSION_NAME, versions: [] }), stderr: '' };
      }
      return { status: 0, stdout: 'DONE', stderr: '' };
    },
  });
  assert.equal(azureResult.status, 'published');
  assert.equal(azureResult.authMode, 'azure-credential');
  assert.ok(azureCalls.some((args) => args.includes('--azure-credential') && args.includes('--packagePath')));

  // 3. Already-published on Marketplace (no SHA-256 metadata) skips publish and explicitly flags maintainer verification
  let publishCalled = false;
  const existingMp = await publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: {},
    runCommand: (_cmd, args) => {
      if (args.includes('publish')) { publishCalled = true; return { status: 0, stdout: '', stderr: '' }; }
      return {
        status: 0,
        stdout: JSON.stringify({
          publisher: { publisherName: PUBLISHER },
          extensionName: EXTENSION_NAME,
          versions: [{ version: '0.3.0' }],
        }),
        stderr: '',
      };
    },
  });
  assert.equal(publishCalled, false, 'must never invoke vsce publish for an already-published version');
  assert.equal(existingMp.status, 'already-published-unverified');
  assert.match(formatStepSummary({ tag: 'v0.3.0', result: existingMp }), /Maintainer verification is required/);

  // 4. Already-published on Open VSX with matching digest vs mismatched digest
  const ovsxVerified = await publishVerifiedPackage({
    target: 'open-vsx',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: { OVSX_PAT: 'pat' },
    runCommand: () => { throw new Error('must not publish duplicate'); },
    fetchResponse: async (url) => {
      if (url.endsWith('.sha256')) return { ok: true, status: 200, text: async () => `${sha}  md-reader-rtl-hs-0.3.0.vsix\n` };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ namespace: PUBLISHER, name: EXTENSION_NAME, version: '0.3.0', files: { sha256: 'https://open-vsx.org/api/sha.sha256' } }),
      };
    },
  });
  assert.equal(ovsxVerified.status, 'already-published-verified');

  await assert.rejects(() => publishVerifiedPackage({
    target: 'open-vsx',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: { OVSX_PAT: 'pat' },
    runCommand: () => { throw new Error('must not publish'); },
    fetchResponse: async (url) => {
      if (url.endsWith('.sha256')) return { ok: true, status: 200, text: async () => `${otherSha}  md-reader-rtl-hs-0.3.0.vsix\n` };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ namespace: PUBLISHER, name: EXTENSION_NAME, version: '0.3.0', files: { sha256: 'https://open-vsx.org/api/sha.sha256' } }),
      };
    },
  }), /does not match verified release VSIX/);

  // 5. Network/auth/CLI errors must fail visibly and retry cleanly when transient error clears
  await assert.rejects(() => publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: {},
    runCommand: () => ({ status: 1, stdout: '', stderr: 'ECONNRESET network error' }),
  }), /Could not query Visual Studio Marketplace/);

  await assert.rejects(() => publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: {},
    runCommand: () => ({
      status: 0,
      stdout: JSON.stringify({ publisher: { publisherName: 'WrongOwner' }, extensionName: EXTENSION_NAME, versions: [] }),
      stderr: '',
    }),
  }), /Unexpected Marketplace publisher/);

  let attempt = 0;
  const retryRunner = (_cmd, args) => {
    if (args.includes('show')) {
      return {
        status: 0,
        stdout: JSON.stringify({ publisher: { publisherName: PUBLISHER }, extensionName: EXTENSION_NAME, versions: [{ version: '0.2.4' }] }),
        stderr: '',
      };
    }
    attempt++;
    if (attempt === 1) return { status: 1, stdout: '', stderr: 'HTTP 401 OIDC token rejected' };
    return { status: 0, stdout: 'Published', stderr: '' };
  };
  await assert.rejects(() => publishVerifiedPackage({
    target: 'marketplace', vsixPath, version: '0.3.0', sha256: sha, env: {}, runCommand: retryRunner,
  }), /HTTP 401 OIDC token rejected/);
  const retried = await publishVerifiedPackage({
    target: 'marketplace', vsixPath, version: '0.3.0', sha256: sha, env: {}, runCommand: retryRunner,
  });
  assert.equal(retried.status, 'published');
  assert.equal(retried.extensionId, EXTENSION_ID);
});

test('README and PUBLISHING docs reflect canonical repository link, permanent installer URLs, and one-tag release policy', () => {
  assert.match(README, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\b/);
  assert.match(README, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/latest\/download\/MdReaderRTL-latest-win-x64-setup\.exe\b/);
  assert.match(README, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/latest\/download\/MdReaderRTL-latest-win-x64-setup\.exe\.sha256\b/);
  assert.doesNotMatch(README, /MdReaderRTL-0\.2\.4-win-x64-setup\.exe/);
  assert.match(README, /unsigned/i);
  assert.match(README, /independent of VS Code/i);
  assert.doesNotMatch(README, /open-vsx/i);

  assert.match(PUBLISHING_DOC, /One-tag stable Marketplace release/);
  assert.match(PUBLISHING_DOC, /workflow_call/);
  assert.match(PUBLISHING_DOC, /reusable workflow/i);
  assert.match(PUBLISHING_DOC, /do not delete or recreate the tag or GitHub Release/i);
});
