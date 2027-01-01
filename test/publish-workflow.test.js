'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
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
const WINDOWS_APP_DOC = fs.readFileSync(path.join(ROOT, 'docs/WINDOWS_APP.md'), 'utf8');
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

function extractPrepareNodeScript() {
  const match = /node - <<'NODE'\r?\n([\s\S]*?)\r?\n[ ]*NODE/.exec(PUBLISH_YML);
  assert.ok(match, 'publish.yml prepare step must contain inline node validation script');
  return match[1].replace(/^[ ]{10}/gm, '');
}

function runPrepareScript(t, { env, ghResponses }) {
  const dir = createTempDir(t);
  const responsesFile = path.join(dir, 'gh-responses.json');
  const outputFile = path.join(dir, 'github-output.txt');
  const scriptFile = path.join(dir, 'prepare.js');
  const preloadFile = path.join(dir, 'mock-gh.js');
  fs.writeFileSync(responsesFile, JSON.stringify(ghResponses), 'utf8');
  fs.writeFileSync(outputFile, '', 'utf8');
  fs.writeFileSync(scriptFile, extractPrepareNodeScript(), 'utf8');
  fs.writeFileSync(preloadFile, `
    const cp = require('node:child_process');
    const fs = require('node:fs');
    const data = JSON.parse(fs.readFileSync(${JSON.stringify(responsesFile)}, 'utf8'));
    cp.execFileSync = (cmd, args) => {
      if (cmd !== 'gh') throw new Error('Unexpected command: ' + cmd);
      if (args[0] === 'release' && args[1] === 'view') return JSON.stringify(data.release);
      if (args[0] === 'api') {
        const endpoint = args[1] || '';
        if (endpoint.includes('/git/ref/tags/')) return JSON.stringify(data.ref);
        if (endpoint.includes('/git/tags/')) return JSON.stringify(data.tagObject);
        if (endpoint.includes('/compare/main...')) return JSON.stringify(data.compare);
      }
      throw new Error('Unexpected gh args: ' + args.join(' '));
    };
  `, 'utf8');

  const result = spawnSync(process.execPath, ['-r', preloadFile, scriptFile], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GITHUB_OUTPUT: outputFile,
      REPOSITORY: 'HamedSanaei/md-reader-rtl',
      ...env,
    },
  });
  const outputs = {};
  for (const line of fs.readFileSync(outputFile, 'utf8').split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0) outputs[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return { status: result.status, stdout: result.stdout || '', stderr: result.stderr || '', outputs };
}

test('Linux release upload is gated on both container checks of the staged packages', () => {
  const job = RELEASE_YML.split('  package-linux:')[1].split('  release:')[0];
  const inspect = job.indexOf('verify-linux release/linux-assets --inspect');
  const upload = job.indexOf('uses: actions/upload-artifact@');
  const recheck = job.lastIndexOf('verify-linux release/linux-assets');
  assert.ok(inspect >= 0 && inspect < recheck && recheck < upload);
  const checks = job.slice(inspect, recheck);
  assert.match(checks, /set -euo pipefail/);
  for (const [script, ext] of [['deb', 'deb'], ['arch', 'pacman']]) {
    const invocation = checks.split('docker run').find((part) => part.includes(`/scripts/verify-linux-${script}.sh`));
    assert.ok(invocation?.includes('$PWD/release/linux-assets:/pkg:ro'));
    assert.ok(invocation.includes(`/pkg/MdReaderRTL-\${version}-linux-x64.${ext}`));
  }
  assert.match(job.slice(upload), /path: release\/linux-assets\//);
});

test('release.yml and publish.yml enforce explicit require_stable gating, permissions, pinned SHAs, and safe concurrency', () => {
  // release.yml gates auto-publish strictly on validated stable tag push after release job succeeds
  // and passes explicit require_stable: true.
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
  assert.match(RELEASE_YML, /require_stable:\s*true/);
  assert.doesNotMatch(RELEASE_YML, /secrets:\s*inherit/);

  // Only publish-marketplace (and publish.yml's publish job) requests id-token: write.
  assert.equal((RELEASE_YML.match(/id-token:\s*write/g) || []).length, 1);
  assert.equal((PUBLISH_YML.match(/id-token:\s*write/g) || []).length, 1);

  // publish.yml declares explicit typed require_stable boolean on both triggers (required on workflow_call)
  // and never infers stable policy from github.event_name.
  assert.match(PUBLISH_YML, /workflow_dispatch:/);
  assert.match(PUBLISH_YML, /workflow_call:/);
  assert.match(PUBLISH_YML, /workflow_call:[\s\S]*?require_stable:[\s\S]*?required:\s*true[\s\S]*?type:\s*boolean/);
  assert.match(PUBLISH_YML, /workflow_dispatch:[\s\S]*?require_stable:[\s\S]*?type:\s*boolean[\s\S]*?default:\s*true/);
  assert.match(PUBLISH_YML, /REQUIRE_STABLE:\s*\$\{\{\s*inputs\.require_stable\s*\}\}/);
  assert.doesNotMatch(PUBLISH_YML, /github\.event_name/);
  assert.doesNotMatch(PUBLISH_YML, /EVENT_NAME/);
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

test('publish.yml prepare script enforces explicit require_stable across stable, prerelease, draft, and unmerged tags', (t) => {
  const commitSha = 'a'.repeat(40);
  const stableRelease = {
    tagName: 'v0.3.0',
    isDraft: false,
    isPrerelease: false,
    assets: [
      { name: 'md-reader-rtl-hs-0.3.0.vsix' },
      { name: 'md-reader-rtl-hs-0.3.0.vsix.sha256' },
    ],
  };
  const prereleaseAssetRelease = {
    tagName: 'v0.3.0-rc.1',
    isDraft: false,
    isPrerelease: true,
    assets: [
      { name: 'md-reader-rtl-hs-0.3.0-rc.1.vsix' },
      { name: 'md-reader-rtl-hs-0.3.0-rc.1.vsix.sha256' },
    ],
  };
  const baseGit = {
    ref: { object: { type: 'commit', sha: commitSha } },
    compare: { status: 'behind', ahead_by: 0 },
  };

  // 1. Stable tag + stable release + require_stable=true => accepted
  const stableOk = runPrepareScript(t, {
    env: { TAG: 'v0.3.0', TARGET: 'marketplace', EXPECTED_SHA256: '1'.repeat(64), REQUIRE_STABLE: 'true' },
    ghResponses: { release: stableRelease, ...baseGit },
  });
  assert.equal(stableOk.status, 0, stableOk.stderr);
  assert.deepEqual(stableOk.outputs, {
    commit_sha: commitSha,
    version: '0.3.0',
    channel: 'stable',
    vsix_name: 'md-reader-rtl-hs-0.3.0.vsix',
    require_stable: 'true',
  });

  // 2. Prerelease tag + require_stable=true => rejected
  const preTagRejected = runPrepareScript(t, {
    env: { TAG: 'v0.3.0-rc.1', TARGET: 'marketplace', EXPECTED_SHA256: '', REQUIRE_STABLE: 'true' },
    ghResponses: { release: prereleaseAssetRelease, ...baseGit },
  });
  assert.notEqual(preTagRejected.status, 0);
  assert.match(preTagRejected.stderr, /Refusing to publish prerelease tag v0\.3\.0-rc\.1/);

  // 3. Stable tag + GitHub release marked isPrerelease=true + require_stable=true => rejected
  const preReleaseFlagRejected = runPrepareScript(t, {
    env: { TAG: 'v0.3.0', TARGET: 'marketplace', EXPECTED_SHA256: '', REQUIRE_STABLE: 'true' },
    ghResponses: { release: { ...stableRelease, isPrerelease: true }, ...baseGit },
  });
  assert.notEqual(preReleaseFlagRejected.status, 0);
  assert.match(preReleaseFlagRejected.stderr, /Refusing to publish prerelease release v0\.3\.0/);

  // 4. Draft release => rejected regardless of require_stable
  for (const flag of ['true', 'false']) {
    const draftRejected = runPrepareScript(t, {
      env: { TAG: 'v0.3.0', TARGET: 'marketplace', EXPECTED_SHA256: '', REQUIRE_STABLE: flag },
      ghResponses: { release: { ...stableRelease, isDraft: true }, ...baseGit },
    });
    assert.notEqual(draftRejected.status, 0);
    assert.match(draftRejected.stderr, /draft release/);
  }

  // 5. Manual dispatch with explicitly permitted prerelease (require_stable=false) => accepted
  const manualPreOk = runPrepareScript(t, {
    env: { TAG: 'v0.3.0-rc.1', TARGET: 'open-vsx', EXPECTED_SHA256: '', REQUIRE_STABLE: 'false' },
    ghResponses: { release: prereleaseAssetRelease, ...baseGit },
  });
  assert.equal(manualPreOk.status, 0, manualPreOk.stderr);
  assert.equal(manualPreOk.outputs.channel, 'prerelease');
  assert.equal(manualPreOk.outputs.require_stable, 'false');

  // 6. Unmerged tag => rejected
  const unmergedRejected = runPrepareScript(t, {
    env: { TAG: 'v0.3.0', TARGET: 'marketplace', EXPECTED_SHA256: '', REQUIRE_STABLE: 'true' },
    ghResponses: { release: stableRelease, ref: baseGit.ref, compare: { status: 'diverged', ahead_by: 1 } },
  });
  assert.notEqual(unmergedRejected.status, 0);
  assert.match(unmergedRejected.stderr, /not an ancestor of main/);

  // 7. Missing/invalid REQUIRE_STABLE => fails closed
  const missingFlagRejected = runPrepareScript(t, {
    env: { TAG: 'v0.3.0', TARGET: 'marketplace', EXPECTED_SHA256: '', REQUIRE_STABLE: '' },
    ghResponses: { release: stableRelease, ...baseGit },
  });
  assert.notEqual(missingFlagRejected.status, 0);
  assert.match(missingFlagRejected.stderr, /REQUIRE_STABLE must be explicitly/);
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

  // 1. Fresh Marketplace publish via OIDC (registry metadata without digest -> visible but unverified)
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
  assert.equal(oidcResult.listingVerified, false);
  assert.match(oidcResult.listingNote, /unverified/i);
  assert.match(formatStepSummary({ tag: 'v0.3.0', result: oidcResult }), /Visible \(byte-equivalence unverified\)/);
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
  assert.equal(azureResult.listingVisible, false);
  assert.equal(azureResult.listingVerified, false);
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
  assert.equal(existingMp.listingVerified, false);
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
  assert.equal(ovsxVerified.listingVerified, true);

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

test('post-publication registry digest check verifies matching digests, fails on mismatch, and distinguishes unverified/unpropagated listings for Marketplace and Open VSX', async () => {
  const sha = 'a'.repeat(64);
  const wrongSha = 'b'.repeat(64);
  const vsixPath = '/tmp/md-reader-rtl-hs-0.3.0.vsix';

  // --- Visual Studio Marketplace ---
  const mpRunner = (afterVersion) => {
    let uploaded = false;
    return (_cmd, args) => {
      if (args.includes('publish')) {
        uploaded = true;
        return { status: 0, stdout: 'Published', stderr: '' };
      }
      const versions = uploaded && afterVersion ? [afterVersion, { version: '0.2.4' }] : [{ version: '0.2.4' }];
      return {
        status: 0,
        stdout: JSON.stringify({ publisher: { publisherName: PUBLISHER }, extensionName: EXTENSION_NAME, versions }),
        stderr: '',
      };
    };
  };

  // Marketplace: matching digest -> visible + verified
  const mpMatch = await publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: {},
    runCommand: mpRunner({ version: '0.3.0', properties: [{ key: 'Microsoft.VisualStudio.Services.VSIX.SHA256', value: sha }] }),
  });
  assert.equal(mpMatch.status, 'published');
  assert.equal(mpMatch.listingVisible, true);
  assert.equal(mpMatch.listingVerified, true);
  assert.match(formatStepSummary({ tag: 'v0.3.0', result: mpMatch }), /Visible \(SHA-256 verified\)/);

  // Marketplace: mismatching digest -> explicit integrity failure
  await assert.rejects(() => publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: {},
    runCommand: mpRunner({ version: '0.3.0', properties: [{ key: 'Microsoft.VisualStudio.Services.VSIX.SHA256', value: wrongSha }] }),
  }), /Post-publish integrity mismatch/);

  // Marketplace: metadata without digest -> visible + unverified
  const mpUnverified = await publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: {},
    runCommand: mpRunner({ version: '0.3.0', properties: [] }),
  });
  assert.equal(mpUnverified.status, 'published');
  assert.equal(mpUnverified.listingVisible, true);
  assert.equal(mpUnverified.listingVerified, false);
  assert.match(formatStepSummary({ tag: 'v0.3.0', result: mpUnverified }), /Visible \(byte-equivalence unverified\)/);

  // Marketplace: not yet propagated -> listingVisible=false, listingVerified=false
  const mpPending = await publishVerifiedPackage({
    target: 'marketplace',
    vsixPath,
    version: '0.3.0',
    sha256: sha,
    env: {},
    runCommand: mpRunner(null),
  });
  assert.equal(mpPending.status, 'published');
  assert.equal(mpPending.listingVisible, false);
  assert.equal(mpPending.listingVerified, false);
  assert.match(formatStepSummary({ tag: 'v0.3.0', result: mpPending }), /Processing \/ pending propagation/);

  // --- Open VSX ---
  const runOvsxScenario = async ({ afterPayload, afterSha }) => {
    let uploaded = false;
    return publishVerifiedPackage({
      target: 'open-vsx',
      vsixPath,
      version: '0.3.0',
      sha256: sha,
      env: { OVSX_PAT: 'pat' },
      runCommand: (_cmd, args) => {
        assert.ok(args.includes('ovsx') && args.includes('publish'));
        uploaded = true;
        return { status: 0, stdout: 'Published', stderr: '' };
      },
      fetchResponse: async (url) => {
        if (!uploaded) return { ok: false, status: 404, text: async () => 'Not found' };
        if (url.endsWith('.sha256')) return { ok: true, status: 200, text: async () => `${afterSha}  md-reader-rtl-hs-0.3.0.vsix\n` };
        if (!afterPayload) return { ok: false, status: 404, text: async () => 'Not found' };
        return { ok: true, status: 200, text: async () => JSON.stringify(afterPayload) };
      },
    });
  };

  // Open VSX: matching digest -> visible + verified
  const ovsxMatch = await runOvsxScenario({
    afterPayload: { namespace: PUBLISHER, name: EXTENSION_NAME, version: '0.3.0', files: { sha256: 'https://open-vsx.org/api/sha.sha256' } },
    afterSha: sha,
  });
  assert.equal(ovsxMatch.status, 'published');
  assert.equal(ovsxMatch.listingVisible, true);
  assert.equal(ovsxMatch.listingVerified, true);
  assert.match(formatStepSummary({ tag: 'v0.3.0', result: ovsxMatch }), /Visible \(SHA-256 verified\)/);

  // Open VSX: mismatching digest -> explicit integrity failure
  await assert.rejects(() => runOvsxScenario({
    afterPayload: { namespace: PUBLISHER, name: EXTENSION_NAME, version: '0.3.0', files: { sha256: 'https://open-vsx.org/api/sha.sha256' } },
    afterSha: wrongSha,
  }), /Post-publish integrity mismatch/);

  // Open VSX: metadata without digest -> visible + unverified
  const ovsxUnverified = await runOvsxScenario({
    afterPayload: { namespace: PUBLISHER, name: EXTENSION_NAME, version: '0.3.0', files: {} },
    afterSha: null,
  });
  assert.equal(ovsxUnverified.status, 'published');
  assert.equal(ovsxUnverified.listingVisible, true);
  assert.equal(ovsxUnverified.listingVerified, false);
  assert.match(formatStepSummary({ tag: 'v0.3.0', result: ovsxUnverified }), /Visible \(byte-equivalence unverified\)/);

  // Open VSX: not yet propagated -> listingVisible=false, listingVerified=false
  const ovsxPending = await runOvsxScenario({ afterPayload: null, afterSha: null });
  assert.equal(ovsxPending.status, 'published');
  assert.equal(ovsxPending.listingVisible, false);
  assert.equal(ovsxPending.listingVerified, false);
  assert.match(formatStepSummary({ tag: 'v0.3.0', result: ovsxPending }), /Processing \/ pending propagation/);
});

test('Marketplace README is VS Code extension-focused without standalone app promotion while GitHub-only docs stay separate', () => {
  assert.match(README, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl(?=[)\s]|$)/);
  assert.match(README, /https:\/\/marketplace\.visualstudio\.com\/items\?itemName=HamedSanaei\.md-reader-rtl-hs\b/);
  assert.match(README, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/latest\/download\/md-reader-rtl-hs-latest\.vsix(?=[)\s]|$)/);
  assert.match(README, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/latest\/download\/md-reader-rtl-hs-latest\.vsix\.sha256(?=[)\s]|$)/);
  assert.match(README, /Install from VSIX/);
  for (const [releaseUrl] of README.matchAll(/https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases[^\s)>]*/gi)) {
    assert.match(
      releaseUrl,
      /^https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/(?:latest\/download|download\/v[^/\s]+)\/md-reader-rtl-hs-[^/\s]+\.vsix(?:\.sha256)?$/,
      `README must not link to generic GitHub Releases pages: ${releaseUrl}`
    );
  }
  assert.doesNotMatch(README, /USER_GUIDE\.md/i);
  assert.doesNotMatch(README, /\.exe\b/i);
  assert.doesNotMatch(README, /MdReaderRTL-/i);
  assert.doesNotMatch(README, /Standalone Windows app/i);
  assert.doesNotMatch(README, /standalone\s+(?:offline\s+)?Windows/i);
  assert.doesNotMatch(README, /Edit Source in Notepad/i);
  assert.doesNotMatch(README, /WINDOWS_APP\.md/i);
  assert.doesNotMatch(README, /(?:ARCHITECTURE|SECURITY|PERFORMANCE|PUBLISHING)\.md/i);
  assert.match(README, /\[developer guide\]\(CONTRIBUTING\.md\)/);
  assert.match(README, /\[Markdown syntax\]\(docs\/MARKDOWN\.md\)/);
  assert.doesNotMatch(README, /open-vsx/i);

  // Separate GitHub-only standalone Windows documentation retains stable installer/checksum links.
  assert.match(WINDOWS_APP_DOC, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/latest\/download\/MdReaderRTL-latest-win-x64-setup\.exe\b/);
  assert.match(WINDOWS_APP_DOC, /https:\/\/github\.com\/HamedSanaei\/md-reader-rtl\/releases\/latest\/download\/MdReaderRTL-latest-win-x64-setup\.exe\.sha256\b/);
  assert.match(WINDOWS_APP_DOC, /unsigned/i);

  assert.match(PUBLISHING_DOC, /One-tag stable Marketplace release/);
  assert.match(PUBLISHING_DOC, /workflow_call/);
  assert.match(PUBLISHING_DOC, /require_stable/);
  assert.match(PUBLISHING_DOC, /never infers stable\/prerelease policy from `github\.event_name`/);
  assert.match(PUBLISHING_DOC, /reusable workflow/i);
  assert.match(PUBLISHING_DOC, /do not delete or recreate the tag or GitHub Release/i);
});

test('Marketplace uses a dedicated bounded icon and keeps the full-resolution desktop source separate', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(manifest.icon, 'media/marketplace-icon.png');
  const icon = fs.readFileSync(path.join(ROOT, manifest.icon));
  assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(icon.readUInt32BE(16), 256);
  assert.equal(icon.readUInt32BE(20), 256);
  const generator = fs.readFileSync(path.join(ROOT, 'desktop/scripts/generate-icons.ps1'), 'utf8');
  assert.ok(generator.includes('media\\marketplace-icon.png'));
  const ignore = fs.readFileSync(path.join(ROOT, '.vscodeignore'), 'utf8');
  assert.ok(ignore.includes('!media/marketplace-icon.png'));
  assert.ok(!ignore.includes('!media/icon.png'));
});
