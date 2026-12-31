'use strict';

const EXTENSION_PUBLISHER = 'HamedSanaei';
const EXTENSION_NAME = 'md-reader-rtl-hs';
const EXTENSION_ID = `${EXTENSION_PUBLISHER}.${EXTENSION_NAME}`;
const MARKETPLACE_QUERY_URL = 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery';
const MARKETPLACE_ITEM_URL = `https://marketplace.visualstudio.com/items?itemName=${EXTENSION_ID}`;
const GITHUB_REPO = 'HamedSanaei/md-reader-rtl';
const GITHUB_RELEASES_URL = `https://github.com/${GITHUB_REPO}/releases`;
const STABLE_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_RETRIES = 1;
const DEFAULT_RETRY_DELAY_MS = 250;

function parseStableVersion(raw, { allowVPrefix = false } = {}) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const normalized = allowVPrefix && trimmed.startsWith('v') ? trimmed.slice(1) : trimmed;
  const match = STABLE_SEMVER.exec(normalized);
  if (!match) return null;
  return {
    version: normalized,
    parts: [Number(match[1]), Number(match[2]), Number(match[3])],
  };
}

function compareStableVersions(a, b) {
  const left = parseStableVersion(a);
  const right = parseStableVersion(b);
  if (!left || !right) return 0;
  for (let i = 0; i < 3; i++) {
    if (left.parts[i] !== right.parts[i]) return left.parts[i] > right.parts[i] ? 1 : -1;
  }
  return 0;
}

function isNewerStableVersion(candidate, installed) {
  const left = parseStableVersion(candidate);
  const right = parseStableVersion(installed);
  return Boolean(left && right && compareStableVersions(left.version, right.version) > 0);
}

function isTrustedReleaseUrl(raw) {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password) return false;
    if (url.hostname === 'github.com') {
      return url.pathname === `/${GITHUB_REPO}/releases` ||
        url.pathname.startsWith(`/${GITHUB_REPO}/releases/`);
    }
    if (url.hostname === 'marketplace.visualstudio.com') {
      return url.pathname === '/items' && url.searchParams.get('itemName') === EXTENSION_ID;
    }
    return false;
  } catch {
    return false;
  }
}

function releaseTagUrl(version) {
  return `${GITHUB_RELEASES_URL}/tag/v${version}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(url, requestInit, {
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
} = {}) {
  if (typeof fetchImpl !== 'function') return { ok: false, error: 'unavailable' };
  const attempts = Math.max(1, maxRetries + 1);
  let lastError = 'network';
  for (let attempt = 0; attempt < attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, { ...requestInit, signal: controller.signal });
      const etag = response.headers?.get?.('etag') || undefined;
      if (response.status === 304) return { ok: true, notModified: true, status: 304, etag };
      if (response.status === 429 || (response.status === 403 && response.headers?.get?.('x-ratelimit-remaining') === '0')) {
        return { ok: false, error: 'rate_limited', status: response.status, etag };
      }
      if (response.status >= 500 && attempt + 1 < attempts) {
        lastError = `http_${response.status}`;
        await sleep(retryDelayMs);
        continue;
      }
      if (!response.ok) return { ok: false, error: `http_${response.status}`, status: response.status, etag };
      try {
        return { ok: true, notModified: false, status: response.status, etag, data: await response.json() };
      } catch {
        return { ok: false, error: 'invalid_json', status: response.status, etag };
      }
    } catch (error) {
      lastError = error?.name === 'AbortError' || error?.name === 'TimeoutError' ? 'timeout' : 'network';
      if (attempt + 1 < attempts) {
        await sleep(retryDelayMs);
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, error: lastError };
}

function parseMarketplaceLatestStable(payload) {
  const extensions = payload?.results?.[0]?.extensions;
  if (!Array.isArray(extensions) || !extensions.length) return null;
  const ext = extensions.find((item) =>
    String(item?.publisher?.publisherName || '').toLowerCase() === EXTENSION_PUBLISHER.toLowerCase() &&
    String(item?.extensionName || '').toLowerCase() === EXTENSION_NAME.toLowerCase()
  );
  if (!ext || !Array.isArray(ext.versions)) return null;
  let best = null;
  for (const entry of ext.versions) {
    const props = Array.isArray(entry?.properties) ? entry.properties : [];
    const pre = props.some((prop) =>
      prop?.key === 'Microsoft.VisualStudio.Code.PreRelease' && String(prop.value).toLowerCase() === 'true'
    );
    if (pre) continue;
    const parsed = parseStableVersion(entry?.version);
    if (parsed && (!best || compareStableVersions(parsed.version, best) > 0)) best = parsed.version;
  }
  return best;
}

async function checkMarketplaceUpdate({
  currentVersion,
  etag,
  cached,
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxRetries = DEFAULT_MAX_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
} = {}) {
  if (!parseStableVersion(currentVersion)) return { status: 'error', currentVersion, error: 'invalid_current_version' };
  const headers = {
    Accept: 'application/json;api-version=6.1-preview.1',
    'Content-Type': 'application/json',
    'User-Agent': `Md-Reader-RTL/${currentVersion}`,
    ...(typeof etag === 'string' && etag.trim() ? { 'If-None-Match': etag.trim() } : {}),
  };
  const body = JSON.stringify({
    filters: [{ criteria: [{ filterType: 7, value: EXTENSION_ID }], pageNumber: 1, pageSize: 1 }],
    // IncludeVersions | IncludeVersionProperties | IncludeLatestPrereleaseAndStableVersionOnly
    flags: 0x10011,
  });
  const response = await fetchJsonWithRetry(MARKETPLACE_QUERY_URL, { method: 'POST', headers, body }, {
    fetchImpl, timeoutMs, maxRetries, retryDelayMs,
  });
  if (!response.ok) return { status: 'error', currentVersion, error: response.error, etag: response.etag || etag };
  if (response.notModified) {
    const cachedVersion = parseStableVersion(cached?.latestVersion)?.version;
    if (cachedVersion && isNewerStableVersion(cachedVersion, currentVersion)) {
      return {
        status: 'update-available', currentVersion, latestVersion: cachedVersion, etag: response.etag || etag,
        notModified: true, actionUrl: MARKETPLACE_ITEM_URL, releaseNotesUrl: releaseTagUrl(cachedVersion),
      };
    }
    return { status: 'up-to-date', currentVersion, latestVersion: cachedVersion || currentVersion, etag: response.etag || etag, notModified: true };
  }
  const latestVersion = parseMarketplaceLatestStable(response.data);
  if (!latestVersion) return { status: 'error', currentVersion, error: 'invalid_metadata', etag: response.etag };
  if (isNewerStableVersion(latestVersion, currentVersion)) {
    return {
      status: 'update-available', currentVersion, latestVersion, etag: response.etag,
      actionUrl: MARKETPLACE_ITEM_URL, releaseNotesUrl: releaseTagUrl(latestVersion),
    };
  }
  return { status: 'up-to-date', currentVersion, latestVersion, etag: response.etag };
}

function shouldNotifyUpdate({ result, dismissedVersion = null, manual = false } = {}) {
  if (!result || result.status !== 'update-available') return false;
  if (manual) return true;
  return !dismissedVersion || result.latestVersion !== dismissedVersion;
}

module.exports = {
  DEFAULT_MAX_RETRIES,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_TIMEOUT_MS,
  EXTENSION_ID,
  EXTENSION_NAME,
  EXTENSION_PUBLISHER,
  GITHUB_RELEASES_URL,
  GITHUB_REPO,
  MARKETPLACE_ITEM_URL,
  MARKETPLACE_QUERY_URL,
  STABLE_SEMVER,
  checkMarketplaceUpdate,
  compareStableVersions,
  fetchJsonWithRetry,
  isNewerStableVersion,
  isTrustedReleaseUrl,
  parseMarketplaceLatestStable,
  parseStableVersion,
  releaseTagUrl,
  shouldNotifyUpdate,
};
