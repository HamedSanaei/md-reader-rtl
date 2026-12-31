'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { VERSION, checksum, releasePlan } = require('./release-assets');

const PUBLISHER = 'HamedSanaei';
const EXTENSION_NAME = 'md-reader-rtl-hs';
const EXTENSION_ID = `${PUBLISHER}.${EXTENSION_NAME}`;
const ALLOWED_TARGETS = Object.freeze(['marketplace', 'open-vsx']);
const SHA256_HEX = /^[0-9a-f]{64}$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const CHECK_VSIX_SCRIPT = path.join(__dirname, 'check-vsix.js');

function validateTarget(target) {
  assert.ok(
    ALLOWED_TARGETS.includes(target),
    `Unsupported publish target "${target}". Allowed targets: ${ALLOWED_TARGETS.join(', ')}`
  );
  return target;
}

function validateExpectedSha256(expectedSha256) {
  if (expectedSha256 === undefined || expectedSha256 === null || expectedSha256 === '') return null;
  assert.equal(typeof expectedSha256, 'string', 'Expected SHA-256 must be a string');
  assert.match(expectedSha256, SHA256_HEX, `Invalid expected SHA-256 digest: ${expectedSha256}`);
  return expectedSha256;
}

function parseTag(tag, { requireStable = false } = {}) {
  assert.equal(typeof tag, 'string', 'Release tag must be a string');
  assert.ok(tag.startsWith('v'), `Release tag must start with "v": ${tag}`);
  const version = tag.slice(1);
  assert.match(version, VERSION, `Invalid release tag version: ${tag}`);
  const plan = releasePlan(version);
  if (requireStable && plan.prerelease) {
    throw new Error(`Refusing to auto-publish prerelease tag ${tag}`);
  }
  const vsixName = plan.packages[0];
  return {
    tag,
    version,
    prerelease: plan.prerelease,
    channel: plan.prerelease ? 'prerelease' : 'stable',
    vsixName,
    checksumName: `${vsixName}.sha256`,
  };
}

function validateReleaseMetadata({ tag, release, commitSha, isMainAncestor, requireStable = false }) {
  const parsed = parseTag(tag, { requireStable });
  assert.ok(release && typeof release === 'object', `GitHub release not found for tag ${tag}`);
  assert.equal(release.tagName, tag, `Release tag mismatch: expected ${tag}, got ${release.tagName}`);
  assert.equal(Boolean(release.isDraft), false, `Refusing to publish draft release ${tag}`);
  if (requireStable) {
    assert.equal(Boolean(release.isPrerelease), false, `Refusing to auto-publish prerelease GitHub release ${tag}`);
  }
  const assetNames = new Set((release.assets || []).map((asset) => asset?.name).filter(Boolean));
  assert.ok(assetNames.has(parsed.vsixName), `Release ${tag} is missing required asset ${parsed.vsixName}`);
  assert.ok(assetNames.has(parsed.checksumName), `Release ${tag} is missing required asset ${parsed.checksumName}`);
  assert.equal(typeof commitSha, 'string', 'Resolved tag commit SHA must be a string');
  assert.match(commitSha, COMMIT_SHA, `Invalid resolved commit SHA for ${tag}: ${commitSha}`);
  assert.equal(isMainAncestor, true, `Refusing to publish ${tag}: commit ${commitSha} is not an ancestor of main`);
  return { ...parsed, commitSha };
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function defaultRunCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    shell: false,
    ...options,
  });
  if (result.error) throw result.error;
  return {
    status: result.status ?? 1,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
  };
}

function defaultCheckVsix(vsixPath, version, runCommand = defaultRunCommand) {
  const result = runCommand(process.execPath, [CHECK_VSIX_SCRIPT, vsixPath, version]);
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(`VSIX verification failed for ${path.basename(vsixPath)}: ${detail || `exit ${result.status}`}`);
  }
  return result.stdout.trim();
}

function verifyDownloadedVsix({
  directory,
  tag,
  expectedSha256,
  packageVersion,
  requireStable = false,
  checkVsix = defaultCheckVsix,
}) {
  const parsed = parseTag(tag, { requireStable });
  const expectedDigest = validateExpectedSha256(expectedSha256);
  if (packageVersion !== undefined) {
    assert.equal(
      packageVersion,
      parsed.version,
      `Checked-out package.json version (${packageVersion}) does not match tag ${tag}`
    );
  }
  const entries = fs.readdirSync(directory).sort();
  const expectedEntries = [parsed.vsixName, parsed.checksumName].sort();
  assert.deepEqual(
    entries,
    expectedEntries,
    `Unexpected downloaded files in ${directory}: expected ${expectedEntries.join(', ')}`
  );

  const vsixPath = path.join(directory, parsed.vsixName);
  const checksumPath = path.join(directory, parsed.checksumName);
  const bytes = fs.readFileSync(vsixPath);
  assert.ok(bytes.length > 0, `Downloaded VSIX is empty: ${parsed.vsixName}`);

  const actualChecksumFile = fs.readFileSync(checksumPath, 'utf8');
  const expectedChecksumFile = checksum(bytes, parsed.vsixName);
  assert.equal(
    actualChecksumFile,
    expectedChecksumFile,
    `Checksum file ${parsed.checksumName} does not strictly match ${parsed.vsixName}`
  );

  const digest = sha256Hex(bytes);
  if (expectedDigest !== null) {
    assert.equal(
      digest,
      expectedDigest,
      `Downloaded VSIX digest (${digest}) does not match verified release candidate digest (${expectedDigest})`
    );
  }

  checkVsix(vsixPath, parsed.version);
  return {
    ...parsed,
    vsixPath,
    sha256: digest,
  };
}

function npxCommand() {
  return process.platform === 'win32' ? 'npx.cmd' : 'npx';
}

function isMarketplaceNotFound(output) {
  return /extension\s+['"]?[^'"\s]+['"]?\s+(?:was\s+)?not\s+found|does\s+not\s+exist|404\b/i.test(output);
}

async function defaultFetchResponse(url) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'md-reader-rtl-release-publisher' },
  });
  return {
    ok: response.ok,
    status: response.status,
    text: () => response.text(),
  };
}

async function inspectMarketplaceVersion({ version, runCommand = defaultRunCommand }) {
  const result = runCommand(npxCommand(), ['--no-install', 'vsce', 'show', EXTENSION_ID, '--json']);
  if (result.status !== 0) {
    const combined = `${result.stdout}\n${result.stderr}`.trim();
    if (isMarketplaceNotFound(combined)) {
      return { status: 'not-found', latestVersion: null };
    }
    throw new Error(`Could not query Visual Studio Marketplace for ${EXTENSION_ID}: ${combined || `exit ${result.status}`}`);
  }
  let data;
  try {
    data = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`Invalid JSON from vsce show for ${EXTENSION_ID}: ${error.message}`);
  }
  assert.equal(
    data?.publisher?.publisherName,
    PUBLISHER,
    `Unexpected Marketplace publisher: ${data?.publisher?.publisherName}`
  );
  assert.equal(
    data?.extensionName,
    EXTENSION_NAME,
    `Unexpected Marketplace extensionName: ${data?.extensionName}`
  );
  const versions = Array.isArray(data.versions) ? data.versions : [];
  const latestVersion = versions[0]?.version || null;
  const match = versions.find((entry) => entry?.version === version);
  if (!match) {
    return { status: 'not-found', latestVersion };
  }
  const digestProp = Array.isArray(match.properties)
    ? match.properties.find((prop) => typeof prop?.key === 'string' && /sha256/i.test(prop.key) && SHA256_HEX.test(prop.value || ''))
    : null;
  if (digestProp) {
    return { status: 'exists-with-digest', version, sha256: digestProp.value.toLowerCase(), latestVersion };
  }
  return { status: 'exists-unverified', version, sha256: null, latestVersion };
}

async function inspectOpenVsxVersion({ version, fetchResponse = defaultFetchResponse }) {
  const url = `https://open-vsx.org/api/${PUBLISHER}/${EXTENSION_NAME}/${encodeURIComponent(version)}`;
  let response;
  try {
    response = await fetchResponse(url);
  } catch (error) {
    throw new Error(`Network error querying Open VSX for ${EXTENSION_ID}@${version}: ${error.message}`);
  }
  if (response.status === 404) {
    return { status: 'not-found', latestVersion: null };
  }
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Open VSX query failed with HTTP ${response.status}: ${body.slice(0, 300)}`);
  }
  let data;
  try {
    data = JSON.parse(body);
  } catch (error) {
    throw new Error(`Invalid JSON from Open VSX for ${EXTENSION_ID}@${version}: ${error.message}`);
  }
  if (data?.error && /not found/i.test(String(data.error))) {
    return { status: 'not-found', latestVersion: null };
  }
  assert.equal(data?.namespace, PUBLISHER, `Unexpected Open VSX namespace: ${data?.namespace}`);
  assert.equal(data?.name, EXTENSION_NAME, `Unexpected Open VSX extension name: ${data?.name}`);
  assert.equal(data?.version, version, `Unexpected Open VSX version: ${data?.version}`);

  const shaUrl = data?.files?.sha256;
  if (typeof shaUrl === 'string' && shaUrl.startsWith('https://')) {
    try {
      const shaResponse = await fetchResponse(shaUrl);
      if (shaResponse.ok) {
        const token = (await shaResponse.text()).trim().split(/\s+/)[0]?.toLowerCase();
        if (SHA256_HEX.test(token || '')) {
          return { status: 'exists-with-digest', version, sha256: token, latestVersion: version };
        }
      }
    } catch {
      // Fall through to exists-unverified rather than falsely claiming verified equivalence.
    }
  }
  return { status: 'exists-unverified', version, sha256: null, latestVersion: version };
}

async function inspectRegistryVersion({ target, version, runCommand = defaultRunCommand, fetchResponse = defaultFetchResponse }) {
  validateTarget(target);
  if (target === 'marketplace') {
    return inspectMarketplaceVersion({ version, runCommand });
  }
  return inspectOpenVsxVersion({ version, fetchResponse });
}

async function publishVerifiedPackage({
  target,
  vsixPath,
  version,
  sha256,
  env = process.env,
  runCommand = defaultRunCommand,
  fetchResponse = defaultFetchResponse,
}) {
  validateTarget(target);
  assert.match(version, VERSION, `Invalid package version: ${version}`);
  validateExpectedSha256(sha256);
  assert.ok(sha256, 'Verified VSIX SHA-256 is required before publishing');

  const existing = await inspectRegistryVersion({ target, version, runCommand, fetchResponse });
  if (existing.status === 'exists-with-digest') {
    if (existing.sha256 !== sha256) {
      throw new Error(
        `Version ${version} already exists on ${target} with SHA-256 ${existing.sha256}, which does not match verified release VSIX ${sha256}`
      );
    }
    return {
      status: 'already-published-verified',
      target,
      extensionId: EXTENSION_ID,
      version,
      sha256,
      listingVisible: true,
      listingVerified: true,
    };
  }
  if (existing.status === 'exists-unverified') {
    return {
      status: 'already-published-unverified',
      target,
      extensionId: EXTENSION_ID,
      version,
      sha256,
      listingVisible: true,
      listingVerified: false,
    };
  }

  let authMode;
  let publishResult;
  if (target === 'marketplace') {
    if (env.AZURE_CLIENT_SECRET) {
      assert.ok(
        env.AZURE_CLIENT_ID && env.AZURE_TENANT_ID,
        'AZURE_CLIENT_ID and AZURE_TENANT_ID must be configured when AZURE_CLIENT_SECRET is set'
      );
      authMode = 'azure-credential';
      publishResult = runCommand(
        npxCommand(),
        ['--no-install', 'vsce', 'publish', '--azure-credential', '--packagePath', vsixPath],
        { env }
      );
    } else {
      authMode = 'oidc';
      publishResult = runCommand(
        npxCommand(),
        ['--no-install', 'vsce', 'publish', '--oidc', '--packagePath', vsixPath],
        { env }
      );
    }
  } else {
    assert.ok(env.OVSX_PAT, 'Configure OVSX_PAT in the open-vsx environment.');
    authMode = 'ovsx-pat';
    publishResult = runCommand(
      npxCommand(),
      ['--no-install', 'ovsx', 'publish', vsixPath],
      { env }
    );
  }

  if (publishResult.status !== 0) {
    const detail = `${publishResult.stdout}\n${publishResult.stderr}`.trim();
    throw new Error(
      `Publishing ${EXTENSION_ID}@${version} to ${target} (${authMode}) failed with exit code ${publishResult.status}: ${detail}`
    );
  }

  let listingVisible = false;
  let listingVerified = false;
  let listingNote = 'Published package uploaded; public registry listing may take several minutes to propagate.';
  let after = null;
  try {
    after = await inspectRegistryVersion({ target, version, runCommand, fetchResponse });
  } catch (error) {
    listingNote = `Upload succeeded, but immediate post-publish listing check was inconclusive (${error.message}). Verify the public listing after registry processing completes.`;
  }

  if (after?.status === 'exists-with-digest') {
    if (after.sha256 !== sha256) {
      throw new Error(
        `Post-publish integrity mismatch for ${EXTENSION_ID}@${version} on ${target}: registry reported SHA-256 ${after.sha256}, expected uploaded VSIX ${sha256}`
      );
    }
    listingVisible = true;
    listingVerified = true;
    listingNote = `Public listing reports ${EXTENSION_ID}@${version} with matching SHA-256.`;
  } else if (after?.status === 'exists-unverified') {
    listingVisible = true;
    listingVerified = false;
    listingNote = `Public listing reports ${EXTENSION_ID}@${version}, but registry metadata does not expose SHA-256 byte-equivalence proof (unverified).`;
  }

  return {
    status: 'published',
    authMode,
    target,
    extensionId: EXTENSION_ID,
    version,
    sha256,
    listingVisible,
    listingVerified,
    listingNote,
  };
}

function formatStepSummary({ tag, result }) {
  const registryLabel = result.target === 'marketplace' ? 'Visual Studio Marketplace' : 'Open VSX';
  const lines = [
    `### ${registryLabel} publication (${EXTENSION_ID}@${result.version})`,
    `- **GitHub Release source:** \`${tag}\` (verified VSIX SHA-256 \`${result.sha256}\`)`,
  ];
  if (result.status === 'published') {
    lines.push(`- **Registry upload:** Succeeded via \`${result.authMode}\`.`);
    const availability = !result.listingVisible
      ? 'Processing / pending propagation'
      : result.listingVerified
        ? 'Visible (SHA-256 verified)'
        : 'Visible (byte-equivalence unverified)';
    lines.push(`- **Public listing availability:** ${availability} — ${result.listingNote}`);
  } else if (result.status === 'already-published-verified') {
    lines.push(`- **Registry upload:** Skipped — exact version \`${result.version}\` is already published with matching SHA-256.`);
    lines.push(`- **Public listing availability:** Visible (SHA-256 verified) (\`${EXTENSION_ID}@${result.version}\`).`);
  } else if (result.status === 'already-published-unverified') {
    lines.push(`- **Registry upload:** Skipped — version \`${result.version}\` already exists on ${registryLabel}, but registry metadata does not expose byte-equivalent SHA-256 proof. **Maintainer verification is required.**`);
    lines.push(`- **Public listing availability:** Existing version \`${result.version}\` detected on ${registryLabel} (byte-equivalence unverified).`);
  }
  return lines.join('\n') + '\n';
}

function releaseOutputSummary(directory, version) {
  const plan = releasePlan(version);
  const vsixName = plan.packages[0];
  const vsixPath = path.join(directory, vsixName);
  const bytes = fs.readFileSync(vsixPath);
  assert.ok(bytes.length > 0, `Empty VSIX: ${vsixName}`);
  assert.equal(
    fs.readFileSync(`${vsixPath}.sha256`, 'utf8'),
    checksum(bytes, vsixName),
    `Invalid checksum for ${vsixName}`
  );
  return {
    channel: plan.prerelease ? 'prerelease' : 'stable',
    version,
    vsixName,
    vsixSha256: sha256Hex(bytes),
  };
}

function writeSummary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown, 'utf8');
  }
}

function parseRequireStableFlag(value) {
  assert.ok(
    value === 'true' || value === 'false',
    `require_stable flag must be "true" or "false", got ${JSON.stringify(value)}`
  );
  return value === 'true';
}

async function runCli(argv) {
  const [command, ...args] = argv;
  if (command === 'verify') {
    const [directory, tag, expectedSha256 = '', requireStableFlag] = args;
    const { version: packageVersion } = require('../package.json');
    const verified = verifyDownloadedVsix({
      directory,
      tag,
      expectedSha256,
      packageVersion,
      requireStable: parseRequireStableFlag(requireStableFlag),
    });
    console.log(JSON.stringify(verified));
    return;
  }
  if (command === 'publish') {
    const [target, directory, tag, expectedSha256 = '', requireStableFlag] = args;
    const { version: packageVersion } = require('../package.json');
    const verified = verifyDownloadedVsix({
      directory,
      tag,
      expectedSha256,
      packageVersion,
      requireStable: parseRequireStableFlag(requireStableFlag),
    });
    const result = await publishVerifiedPackage({
      target,
      vsixPath: verified.vsixPath,
      version: verified.version,
      sha256: verified.sha256,
    });
    const summary = formatStepSummary({ tag, result });
    writeSummary(summary);
    if (result.status === 'already-published-unverified') {
      console.log(
        `::warning::${EXTENSION_ID}@${result.version} already exists on ${target}; registry metadata does not expose byte-equivalent SHA-256 proof. Maintainer verification required.`
      );
    }
    console.log(JSON.stringify(result));
    return;
  }
  if (command === 'release-output') {
    const [directory] = args;
    const { version } = require('../package.json');
    console.log(JSON.stringify(releaseOutputSummary(directory, version)));
    return;
  }
  throw new Error('Expected verify, publish, or release-output');
}

if (require.main === module) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(error?.message || error);
    process.exitCode = 1;
  });
}

module.exports = {
  ALLOWED_TARGETS,
  EXTENSION_ID,
  EXTENSION_NAME,
  PUBLISHER,
  formatStepSummary,
  inspectMarketplaceVersion,
  inspectOpenVsxVersion,
  inspectRegistryVersion,
  parseTag,
  publishVerifiedPackage,
  releaseOutputSummary,
  sha256Hex,
  validateExpectedSha256,
  validateReleaseMetadata,
  validateTarget,
  verifyDownloadedVsix,
};
