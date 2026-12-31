'use strict';

const {
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_TIMEOUT_MS,
  GITHUB_RELEASES_URL,
  GITHUB_REPO,
  fetchJsonWithRetry,
  isNewerStableVersion,
  isTrustedReleaseUrl,
  parseStableVersion,
  releaseTagUrl,
} = require('../../src/updates');

const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
const STABLE_WIN_INSTALLER_ALIAS = 'MdReaderRTL-latest-win-x64-setup.exe';

function detectLinuxDistro(osReleaseContent) {
  if (typeof osReleaseContent !== 'string' || !osReleaseContent.trim()) return 'unknown';
  const values = {};
  for (const line of osReleaseContent.split(/\r?\n/)) {
    const match = /^(ID|ID_LIKE)=(.*)$/.exec(line.trim());
    if (!match) continue;
    values[match[1]] = match[2].trim().replace(/^["']|["']$/g, '').toLowerCase();
  }
  const tokens = new Set(
    [values.ID || '', ...(values.ID_LIKE || '').split(/\s+/)]
      .map((item) => item.trim())
      .filter(Boolean)
  );
  for (const debToken of ['debian', 'ubuntu', 'linuxmint', 'pop', 'elementary', 'kali', 'raspbian', 'zorin']) {
    if (tokens.has(debToken)) return 'debian';
  }
  for (const archToken of ['arch', 'archlinux', 'manjaro', 'endeavouros', 'garuda', 'cachyos', 'artix']) {
    if (tokens.has(archToken)) return 'arch';
  }
  return 'unknown';
}

function validAssetDownloadUrl(asset) {
  const url = asset?.browser_download_url;
  return isTrustedReleaseUrl(url) ? url : null;
}

function resolveDesktopDownload(release, {
  version,
  platform = process.platform,
  arch = process.arch,
  linuxDistro = 'unknown',
  isWindowsStore = false,
} = {}) {
  const fallbackNotes = releaseTagUrl(version);
  const releaseNotesUrl = isTrustedReleaseUrl(release?.html_url) ? release.html_url : fallbackNotes;
  if (isWindowsStore) {
    return {
      managedByStore: true,
      downloadUrl: null,
      releaseNotesUrl,
      packageKind: 'microsoft-store',
      assetName: null,
    };
  }
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const findAsset = (name) => assets.find((entry) => entry && entry.name === name);

  if (platform === 'win32') {
    const aliasAsset = findAsset(STABLE_WIN_INSTALLER_ALIAS);
    const versionedName = `MdReaderRTL-${version}-win-x64-setup.exe`;
    const versionedAsset = findAsset(versionedName);
    if (aliasAsset && validAssetDownloadUrl(aliasAsset)) {
      return {
        managedByStore: false,
        downloadUrl: `${GITHUB_RELEASES_URL}/latest/download/${STABLE_WIN_INSTALLER_ALIAS}`,
        releaseNotesUrl,
        packageKind: 'windows-installer',
        assetName: STABLE_WIN_INSTALLER_ALIAS,
      };
    }
    if (versionedAsset && validAssetDownloadUrl(versionedAsset)) {
      return {
        managedByStore: false,
        downloadUrl: validAssetDownloadUrl(versionedAsset),
        releaseNotesUrl,
        packageKind: 'windows-installer',
        assetName: versionedName,
      };
    }
    return {
      managedByStore: false,
      downloadUrl: releaseNotesUrl,
      releaseNotesUrl,
      packageKind: 'release-page',
      assetName: null,
    };
  }

  if (platform === 'linux' && arch === 'x64') {
    if (linuxDistro === 'debian') {
      const name = `MdReaderRTL-${version}-linux-x64.deb`;
      const url = validAssetDownloadUrl(findAsset(name));
      if (url) {
        return { managedByStore: false, downloadUrl: url, releaseNotesUrl, packageKind: 'linux-deb', assetName: name };
      }
    } else if (linuxDistro === 'arch') {
      const name = `MdReaderRTL-${version}-linux-x64.pacman`;
      const url = validAssetDownloadUrl(findAsset(name));
      if (url) {
        return { managedByStore: false, downloadUrl: url, releaseNotesUrl, packageKind: 'linux-pacman', assetName: name };
      }
    }
  }

  return {
    managedByStore: false,
    downloadUrl: releaseNotesUrl,
    releaseNotesUrl,
    packageKind: 'release-page',
    assetName: null,
  };
}

async function checkGitHubDesktopUpdate({
  currentVersion,
  etag,
  cached,
  platform = process.platform,
  arch = process.arch,
  linuxDistro = 'unknown',
  isWindowsStore = false,
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
} = {}) {
  if (isWindowsStore) {
    return { status: 'managed', currentVersion, packageKind: 'microsoft-store' };
  }
  if (!parseStableVersion(currentVersion)) {
    return { status: 'error', currentVersion, error: 'invalid_current_version' };
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': `Md-Reader-RTL/${currentVersion}`,
    ...(typeof etag === 'string' && etag.trim() ? { 'If-None-Match': etag.trim() } : {}),
  };

  const response = await fetchJsonWithRetry(GITHUB_LATEST_RELEASE_URL, { method: 'GET', headers }, {
    fetchImpl, timeoutMs, maxRetries, retryDelayMs,
  });

  if (!response.ok) {
    return { status: 'error', currentVersion, error: response.error, etag: response.etag || etag };
  }
  if (response.notModified) {
    const cachedVersion = parseStableVersion(cached?.latestVersion)?.version;
    if (cachedVersion && isNewerStableVersion(cachedVersion, currentVersion)) {
      const downloadUrl = isTrustedReleaseUrl(cached?.downloadUrl) ? cached.downloadUrl : releaseTagUrl(cachedVersion);
      const releaseNotesUrl = isTrustedReleaseUrl(cached?.releaseNotesUrl) ? cached.releaseNotesUrl : releaseTagUrl(cachedVersion);
      return {
        status: 'update-available',
        currentVersion,
        latestVersion: cachedVersion,
        etag: response.etag || etag,
        notModified: true,
        downloadUrl,
        releaseNotesUrl,
        packageKind: cached?.packageKind || 'release-page',
        assetName: cached?.assetName || null,
      };
    }
    return {
      status: 'up-to-date',
      currentVersion,
      latestVersion: cachedVersion || currentVersion,
      etag: response.etag || etag,
      notModified: true,
    };
  }

  const release = response.data;
  if (!release || typeof release !== 'object' || Array.isArray(release)) {
    return { status: 'error', currentVersion, error: 'invalid_metadata', etag: response.etag };
  }
  if (release.draft === true) return { status: 'ignored', reason: 'draft', currentVersion, etag: response.etag };
  if (release.prerelease === true) return { status: 'ignored', reason: 'prerelease', currentVersion, etag: response.etag };
  const parsed = parseStableVersion(release.tag_name, { allowVPrefix: true });
  if (!parsed) return { status: 'ignored', reason: 'invalid_tag', currentVersion, etag: response.etag };

  const latestVersion = parsed.version;
  const resolved = resolveDesktopDownload(release, {
    version: latestVersion,
    platform,
    arch,
    linuxDistro,
    isWindowsStore,
  });

  if (isNewerStableVersion(latestVersion, currentVersion)) {
    return {
      status: 'update-available',
      currentVersion,
      latestVersion,
      etag: response.etag,
      downloadUrl: resolved.downloadUrl,
      releaseNotesUrl: resolved.releaseNotesUrl,
      packageKind: resolved.packageKind,
      assetName: resolved.assetName,
    };
  }
  return {
    status: 'up-to-date',
    currentVersion,
    latestVersion,
    etag: response.etag,
    downloadUrl: resolved.downloadUrl,
    releaseNotesUrl: resolved.releaseNotesUrl,
    packageKind: resolved.packageKind,
    assetName: resolved.assetName,
  };
}

module.exports = {
  GITHUB_LATEST_RELEASE_URL,
  STABLE_WIN_INSTALLER_ALIAS,
  checkGitHubDesktopUpdate,
  detectLinuxDistro,
  resolveDesktopDownload,
};
