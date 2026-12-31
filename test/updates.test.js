'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  EXTENSION_ID,
  EXTENSION_NAME,
  EXTENSION_PUBLISHER,
  MARKETPLACE_ITEM_URL,
  MARKETPLACE_QUERY_URL,
  checkMarketplaceUpdate,
  isNewerStableVersion,
  isTrustedReleaseUrl,
  parseStableVersion,
  shouldNotifyUpdate,
} = require('../src/updates');
const {
  GITHUB_LATEST_RELEASE_URL,
  STABLE_WIN_INSTALLER_ALIAS,
  checkGitHubDesktopUpdate,
  detectLinuxDistro,
} = require('../desktop/lib/updates');
const { readerSettings, validPreference } = require('../src/settings');
const { DesktopConfigStore, sanitizeStored } = require('../desktop/lib/config');
const { validDesktopMessage } = require('../desktop/lib/security');
const { shell } = require('../src/shell');

const ROOT = path.resolve(__dirname, '..');

function mockResponse({ status = 200, headers = {}, json, text } = {}) {
  const headerMap = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => headerMap.get(String(name).toLowerCase()) ?? null },
    async json() {
      if (typeof text === 'string') return JSON.parse(text);
      return json;
    },
  };
}

function marketplacePayload(versions, { publisher = EXTENSION_PUBLISHER, name = EXTENSION_NAME } = {}) {
  return {
    results: [{
      extensions: [{
        publisher: { publisherName: publisher },
        extensionName: name,
        versions,
      }],
    }],
  };
}

function githubReleasePayload(version, extra = {}) {
  return {
    tag_name: `v${version}`,
    draft: false,
    prerelease: false,
    html_url: `https://github.com/HamedSanaei/md-reader-rtl/releases/tag/v${version}`,
    assets: [
      {
        name: STABLE_WIN_INSTALLER_ALIAS,
        browser_download_url: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v${version}/${STABLE_WIN_INSTALLER_ALIAS}`,
      },
      {
        name: `MdReaderRTL-${version}-win-x64-setup.exe`,
        browser_download_url: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v${version}/MdReaderRTL-${version}-win-x64-setup.exe`,
      },
      {
        name: `MdReaderRTL-${version}-linux-x64.deb`,
        browser_download_url: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v${version}/MdReaderRTL-${version}-linux-x64.deb`,
      },
      {
        name: `MdReaderRTL-${version}-linux-x64.pacman`,
        browser_download_url: `https://github.com/HamedSanaei/md-reader-rtl/releases/download/v${version}/MdReaderRTL-${version}-linux-x64.pacman`,
      },
    ],
    ...extra,
  };
}

test('SemVer parsing, comparison, distro detection, and trusted URL checks are strict', () => {
  assert.equal(parseStableVersion('0.3.0').version, '0.3.0');
  assert.equal(parseStableVersion('v0.4.0', { allowVPrefix: true }).version, '0.4.0');
  assert.equal(parseStableVersion('v0.4.0'), null);
  assert.equal(parseStableVersion('0.4.0-rc.1'), null);
  assert.equal(parseStableVersion('0.4.0+build.1'), null);
  assert.equal(parseStableVersion('01.2.3'), null);
  assert.equal(parseStableVersion('invalid'), null);

  assert.equal(isNewerStableVersion('0.3.1', '0.3.0'), true);
  assert.equal(isNewerStableVersion('0.4.0', '0.3.9'), true);
  assert.equal(isNewerStableVersion('1.0.0', '0.9.9'), true);
  assert.equal(isNewerStableVersion('0.3.0', '0.3.0'), false);
  assert.equal(isNewerStableVersion('0.2.9', '0.3.0'), false);
  assert.equal(isNewerStableVersion('0.4.0-rc.1', '0.3.0'), false);

  assert.equal(detectLinuxDistro('ID=ubuntu\nID_LIKE=debian\n'), 'debian');
  assert.equal(detectLinuxDistro('ID="debian"\n'), 'debian');
  assert.equal(detectLinuxDistro('ID=arch\n'), 'arch');
  assert.equal(detectLinuxDistro('ID=endeavouros\nID_LIKE=arch\n'), 'arch');
  assert.equal(detectLinuxDistro('ID=fedora\n'), 'unknown');
  assert.equal(detectLinuxDistro(''), 'unknown');

  assert.equal(isTrustedReleaseUrl(MARKETPLACE_ITEM_URL), true);
  assert.equal(isTrustedReleaseUrl('https://github.com/HamedSanaei/md-reader-rtl/releases/tag/v0.4.0'), true);
  assert.equal(isTrustedReleaseUrl('https://evil.example/download.exe'), false);
  assert.equal(isTrustedReleaseUrl('http://github.com/HamedSanaei/md-reader-rtl/releases'), false);
  assert.equal(isTrustedReleaseUrl('https://github.com/other/repo/releases/tag/v0.4.0'), false);
});

test('VS Code Marketplace update checks validate publisher/ID, ignore prereleases, reuse ETag/304, and send no document data', async () => {
  const requests = [];
  const res = await checkMarketplaceUpdate({
    currentVersion: '0.3.0',
    fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return mockResponse({
        status: 200,
        headers: { etag: '"mp-v1"' },
        json: marketplacePayload([
          { version: '0.5.0', properties: [{ key: 'Microsoft.VisualStudio.Code.PreRelease', value: 'true' }] },
          { version: '0.4.1-rc.1', properties: [] },
          { version: '0.4.0', properties: [] },
          { version: '0.3.0', properties: [] },
        ]),
      });
    },
  });
  assert.equal(res.status, 'update-available');
  assert.equal(res.latestVersion, '0.4.0');
  assert.equal(res.actionUrl, MARKETPLACE_ITEM_URL);
  assert.equal(res.releaseNotesUrl, 'https://github.com/HamedSanaei/md-reader-rtl/releases/tag/v0.4.0');
  assert.equal(res.etag, '"mp-v1"');

  // Verify privacy: only extension ID metadata is transmitted, no auth or document paths.
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, MARKETPLACE_QUERY_URL);
  assert.equal(requests[0].init.headers.Authorization, undefined);
  assert.equal(requests[0].init.headers.Cookie, undefined);
  const sentBody = JSON.parse(requests[0].init.body);
  assert.equal(sentBody.flags, 0x10011);
  assert.deepEqual(sentBody.filters[0].criteria, [{ filterType: 7, value: EXTENSION_ID }]);

  // HTTP 304 with ETag reuses cached metadata cleanly.
  let seenIfNoneMatch = null;
  const cachedRes = await checkMarketplaceUpdate({
    currentVersion: '0.3.0',
    etag: res.etag,
    cached: res,
    fetchImpl: async (_url, init) => {
      seenIfNoneMatch = init.headers['If-None-Match'];
      return mockResponse({ status: 304, headers: { etag: '"mp-v1"' } });
    },
  });
  assert.equal(seenIfNoneMatch, '"mp-v1"');
  assert.equal(cachedRes.status, 'update-available');
  assert.equal(cachedRes.notModified, true);
  assert.equal(cachedRes.etag, res.etag);
  assert.equal(cachedRes.latestVersion, '0.4.0');

  // Up-to-date when installed equals latest.
  const sameRes = await checkMarketplaceUpdate({
    currentVersion: '0.4.0',
    fetchImpl: async () => mockResponse({
      status: 200,
      json: marketplacePayload([{ version: '0.4.0', properties: [] }]),
    }),
  });
  assert.equal(sameRes.status, 'up-to-date');

  // Wrong publisher/extension ID is rejected.
  const wrongPublisher = await checkMarketplaceUpdate({
    currentVersion: '0.3.0',
    fetchImpl: async () => mockResponse({
      status: 200,
      json: marketplacePayload([{ version: '9.9.9', properties: [] }], { publisher: 'OtherPublisher' }),
    }),
  });
  assert.equal(wrongPublisher.status, 'error');
  assert.equal(wrongPublisher.error, 'invalid_metadata');
});

test('Marketplace selects the stable release regardless of channel order and rejects missing stable metadata', async () => {
  const stable = { version: '0.4.0', properties: [] };
  const preview = { version: '0.5.0', properties: [{ key: 'Microsoft.VisualStudio.Code.PreRelease', value: 'true' }] };
  const check = (json) => checkMarketplaceUpdate({
    currentVersion: '0.3.0',
    fetchImpl: async () => mockResponse({ json }),
  });
  for (const versions of [[stable], [preview, stable], [stable, preview]]) {
    const result = await check(marketplacePayload(versions));
    assert.equal(result.status, 'update-available');
    assert.equal(result.latestVersion, '0.4.0');
  }
  for (const json of [
    marketplacePayload([preview]),
    marketplacePayload([{ version: '0.4.0-rc.1' }]),
    marketplacePayload(null),
    { results: [{}] },
  ]) {
    const result = await check(json);
    assert.equal(result.status, 'error');
    assert.equal(result.error, 'invalid_metadata');
  }
});

test('GitHub desktop update checks select host-specific links, skip Store builds, and reject drafts/prereleases/invalid tags', async () => {
  // Windows standalone -> stable alias
  const win = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    platform: 'win32',
    arch: 'x64',
    fetchImpl: async (url) => {
      assert.equal(url, GITHUB_LATEST_RELEASE_URL);
      return mockResponse({ status: 200, headers: { etag: '"gh-1"' }, json: githubReleasePayload('0.4.0') });
    },
  });
  assert.equal(win.status, 'update-available');
  assert.equal(win.packageKind, 'windows-installer');
  assert.equal(win.downloadUrl, `https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/${STABLE_WIN_INSTALLER_ALIAS}`);

  // Microsoft Store -> managed without hitting network
  let storeFetched = false;
  const store = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    platform: 'win32',
    isWindowsStore: true,
    fetchImpl: async () => { storeFetched = true; return mockResponse({ status: 200, json: {} }); },
  });
  assert.equal(store.status, 'managed');
  assert.equal(storeFetched, false);

  // Linux Debian -> .deb asset
  const deb = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    platform: 'linux',
    arch: 'x64',
    linuxDistro: 'debian',
    fetchImpl: async () => mockResponse({ status: 200, json: githubReleasePayload('0.4.0') }),
  });
  assert.equal(deb.status, 'update-available');
  assert.equal(deb.packageKind, 'linux-deb');
  assert.equal(deb.assetName, 'MdReaderRTL-0.4.0-linux-x64.deb');
  assert.match(deb.downloadUrl, /MdReaderRTL-0\.4\.0-linux-x64\.deb$/);

  // Linux Arch -> .pacman asset
  const arch = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    platform: 'linux',
    arch: 'x64',
    linuxDistro: 'arch',
    fetchImpl: async () => mockResponse({ status: 200, json: githubReleasePayload('0.4.0') }),
  });
  assert.equal(arch.status, 'update-available');
  assert.equal(arch.packageKind, 'linux-pacman');
  assert.equal(arch.assetName, 'MdReaderRTL-0.4.0-linux-x64.pacman');
  assert.match(arch.downloadUrl, /MdReaderRTL-0\.4\.0-linux-x64\.pacman$/);

  // Unknown Linux distro -> release page (never guesses)
  const unknown = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    platform: 'linux',
    arch: 'x64',
    linuxDistro: 'unknown',
    fetchImpl: async () => mockResponse({ status: 200, json: githubReleasePayload('0.4.0') }),
  });
  assert.equal(unknown.status, 'update-available');
  assert.equal(unknown.packageKind, 'release-page');
  assert.equal(unknown.downloadUrl, 'https://github.com/HamedSanaei/md-reader-rtl/releases/tag/v0.4.0');

  // Draft, prerelease, and invalid tag are rejected.
  for (const [label, extra, expectedReason] of [
    ['draft', { draft: true }, 'draft'],
    ['prerelease flag', { prerelease: true }, 'prerelease'],
    ['prerelease tag', { tag_name: 'v0.4.0-rc.1' }, 'invalid_tag'],
    ['bad tag', { tag_name: 'release-latest' }, 'invalid_tag'],
  ]) {
    const res = await checkGitHubDesktopUpdate({
      currentVersion: '0.3.0',
      platform: 'win32',
      fetchImpl: async () => mockResponse({ status: 200, json: githubReleasePayload('0.4.0', extra) }),
    });
    assert.equal(res.status, 'ignored', label);
    assert.equal(res.reason, expectedReason, label);
  }
});

test('network errors, timeouts, malformed JSON, rate limits, 304, and bounded retries are handled safely', async () => {
  // Invalid JSON
  const badJson = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    fetchImpl: async () => mockResponse({ status: 200, text: '{not-json' }),
  });
  assert.equal(badJson.status, 'error');
  assert.equal(badJson.error, 'invalid_json');

  // Rate limit 429 does NOT retry
  let rateCalls = 0;
  const limited = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    maxRetries: 2,
    retryDelayMs: 5,
    fetchImpl: async () => {
      rateCalls++;
      return mockResponse({ status: 429 });
    },
  });
  assert.equal(limited.status, 'error');
  assert.equal(limited.error, 'rate_limited');
  assert.equal(rateCalls, 1);

  // Offline / DNS error retries once (bounded) then fails cleanly
  let offlineCalls = 0;
  const offline = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    maxRetries: 1,
    retryDelayMs: 5,
    fetchImpl: async () => {
      offlineCalls++;
      const err = new Error('getaddrinfo ENOTFOUND api.github.com');
      err.code = 'ENOTFOUND';
      throw err;
    },
  });
  assert.equal(offline.status, 'error');
  assert.equal(offline.error, 'network');
  assert.equal(offlineCalls, 2);

  // Timeout aborts cleanly
  const timedOut = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    timeoutMs: 25,
    maxRetries: 0,
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    }),
  });
  assert.equal(timedOut.status, 'error');
  assert.equal(timedOut.error, 'timeout');

  // Transient 503 recovers on bounded retry
  let transientCalls = 0;
  const recovered = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    maxRetries: 1,
    retryDelayMs: 5,
    fetchImpl: async () => {
      transientCalls++;
      if (transientCalls === 1) return mockResponse({ status: 503 });
      return mockResponse({ status: 200, json: githubReleasePayload('0.4.0') });
    },
  });
  assert.equal(transientCalls, 2);
  assert.equal(recovered.status, 'update-available');

  // HTTP 304 on GitHub release reuses ETag and cached payload
  let sentEtag = null;
  const notMod = await checkGitHubDesktopUpdate({
    currentVersion: '0.3.0',
    etag: '"etag-42"',
    cached: {
      latestVersion: '0.4.0',
      downloadUrl: `https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/${STABLE_WIN_INSTALLER_ALIAS}`,
      releaseNotesUrl: 'https://github.com/HamedSanaei/md-reader-rtl/releases/tag/v0.4.0',
      packageKind: 'windows-installer',
      assetName: STABLE_WIN_INSTALLER_ALIAS,
    },
    fetchImpl: async (_url, init) => {
      sentEtag = init.headers['If-None-Match'];
      return mockResponse({ status: 304, headers: { etag: '"etag-42"' } });
    },
  });
  assert.equal(sentEtag, '"etag-42"');
  assert.equal(notMod.status, 'update-available');
  assert.equal(notMod.notModified, true);
  assert.equal(notMod.downloadUrl, `https://github.com/HamedSanaei/md-reader-rtl/releases/latest/download/${STABLE_WIN_INSTALLER_ALIAS}`);
});

test('dismissal suppression policy suppresses exact dismissed version but notifies on newer release or manual check', () => {
  const v031 = { status: 'update-available', latestVersion: '0.3.1' };
  const v040 = { status: 'update-available', latestVersion: '0.4.0' };
  assert.equal(shouldNotifyUpdate({ result: v031, dismissedVersion: null, manual: false }), true);
  assert.equal(shouldNotifyUpdate({ result: v031, dismissedVersion: '0.3.1', manual: false }), false);
  assert.equal(shouldNotifyUpdate({ result: v040, dismissedVersion: '0.3.1', manual: false }), true);
  assert.equal(shouldNotifyUpdate({ result: v031, dismissedVersion: '0.3.1', manual: true }), true);
  assert.equal(shouldNotifyUpdate({ result: { status: 'up-to-date' }, dismissedVersion: null, manual: true }), false);
});

test('settings, desktop config store, security IPC, and shared shell integrate checkForUpdates cleanly', (t) => {
  assert.equal(readerSettings({}).checkForUpdates, true);
  assert.equal(readerSettings({ checkForUpdates: false }).checkForUpdates, false);
  assert.equal(validPreference('checkForUpdates', true), true);
  assert.equal(validPreference('checkForUpdates', false), true);
  assert.equal(validPreference('checkForUpdates', 'yes'), false);

  // Existing desktop settings without checkForUpdates receive default true without losing previous settings.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-reader-updates-cfg-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ fontSize: 21, appearance: 'dark', modes: { a: 'rtl' } }));
  const store = new DesktopConfigStore(dir);
  assert.equal(store.data.checkForUpdates, true);
  assert.equal(store.data.fontSize, 21);
  assert.equal(store.data.appearance, 'dark');
  assert.equal(store.data.modes.a, 'rtl');
  assert.equal(store.data.lastDismissedUpdateVersion, null);

  store.setDismissedUpdateVersion('0.3.1');
  store.setPreferences({ checkForUpdates: false });
  store.setUpdateCache({ etag: '"e1"', latestVersion: '0.3.1', packageKind: 'windows-installer' });

  const reloaded = new DesktopConfigStore(dir);
  assert.equal(reloaded.data.checkForUpdates, false);
  assert.equal(reloaded.data.lastDismissedUpdateVersion, '0.3.1');
  assert.equal(reloaded.data.updateCache.etag, '"e1"');
  assert.equal(reloaded.data.updateCache.latestVersion, '0.3.1');
  assert.equal(sanitizeStored({ lastDismissedUpdateVersion: 'bad-ver' }).lastDismissedUpdateVersion, null);

  // Desktop IPC validation for updateAction
  assert.equal(validDesktopMessage({ type: 'updateAction', action: 'later', version: '0.4.0' }), true);
  assert.equal(validDesktopMessage({ type: 'updateAction', action: 'disable' }), true);
  assert.equal(validDesktopMessage({ type: 'updateAction', action: 'exec', version: '0.4.0' }), false);
  assert.equal(validDesktopMessage({ type: 'updateAction', action: 'open', version: '0.4.0-rc.1' }), false);

  // Shared shell exposes checkForUpdates in both VS Code and desktop, and update banner on desktop.
  assert.match(shell({ host: 'vscode' }), /data-preference="checkForUpdates"/);
  assert.match(shell({ host: 'desktop' }), /data-preference="checkForUpdates"/);
  assert.match(shell({ host: 'desktop' }), /id="update-banner"/);
});

test('VS Code extension runs update check once per process, respects opt-out/dismissal, and supports manual check', async (t) => {
  const originalLoad = Module._load;
  const originalEnv = process.env.MD_READER_DISABLE_UPDATE_CHECK;
  delete process.env.MD_READER_DISABLE_UPDATE_CHECK;

  const commands = new Map();
  const executed = [];
  const infoMessages = [];
  const warnMessages = [];
  const configValues = new Map([['checkForUpdates', true], ['language', 'en']]);
  const configTargets = [];
  const globalStateMap = new Map();
  let nextChoice = undefined;

  class Uri {
    constructor(fsPath) { this.scheme = 'file'; this.fsPath = fsPath; this.path = fsPath.replace(/\\/g, '/'); }
    toString() { return 'file://' + this.path; }
    static file(fsPath) { return new Uri(fsPath); }
    static parse(raw) { return new Uri(raw); }
    static joinPath(base, ...parts) { return new Uri(path.join(base.fsPath, ...parts)); }
  }

  const vscodeMock = {
    Uri,
    TabInputCustom: class {},
    TabInputText: class {},
    ViewColumn: { Beside: 2 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    env: { language: 'en', openExternal: async (u) => { executed.push(['openExternal', u.fsPath]); return true; } },
    commands: {
      registerCommand(id, handler) { commands.set(id, handler); return { dispose: () => {} }; },
      async executeCommand(id, ...args) { executed.push([id, ...args]); return true; },
    },
    window: {
      tabGroups: {
        all: [],
        activeTabGroup: { activeTab: undefined },
        onDidChangeTabs: () => ({ dispose: () => {} }),
        onDidChangeTabGroups: () => ({ dispose: () => {} }),
      },
      registerCustomEditorProvider: () => ({ dispose: () => {} }),
      showInformationMessage: async (msg, ...buttons) => {
        infoMessages.push({ msg, buttons });
        return typeof nextChoice === 'function' ? nextChoice(buttons) : nextChoice;
      },
      showWarningMessage: async (msg) => { warnMessages.push(msg); },
      setStatusBarMessage: () => {},
    },
    workspace: {
      textDocuments: [],
      getWorkspaceFolder: () => null,
      getConfiguration: () => ({
        get: (key, fallback) => (configValues.has(key) ? configValues.get(key) : fallback),
        inspect: () => undefined,
        update: async (key, value, target) => {
          configValues.set(key, value);
          configTargets.push({ key, value, target });
        },
      }),
      onDidChangeTextDocument: () => ({ dispose: () => {} }),
      onDidChangeConfiguration: () => ({ dispose: () => {} }),
    },
  };

  const extensionPath = require.resolve('../src/extension');
  delete require.cache[extensionPath];
  Module._load = function (request) {
    if (request === 'vscode') return vscodeMock;
    return originalLoad.apply(this, arguments);
  };
  t.after(() => {
    Module._load = originalLoad;
    delete require.cache[extensionPath];
    if (originalEnv !== undefined) process.env.MD_READER_DISABLE_UPDATE_CHECK = originalEnv;
  });

  // Prevent real network call during automatic startup inside activate().
  process.env.MD_READER_DISABLE_UPDATE_CHECK = '1';
  const extension = require('../src/extension');
  const subscriptions = [];
  const context = {
    extensionUri: Uri.file(ROOT),
    extension: { packageJSON: { version: '0.3.0' } },
    subscriptions,
    globalState: {
      get: (k, d) => (globalStateMap.has(k) ? globalStateMap.get(k) : d),
      update: async (k, v) => { globalStateMap.set(k, v); },
    },
    workspaceState: { get: (_k, d) => d, update: async () => {} },
  };
  const api = extension.activate(context);
  t.after(() => { for (const sub of subscriptions) sub?.dispose?.(); });
  delete process.env.MD_READER_DISABLE_UPDATE_CHECK;

  assert.ok(commands.has('mdReaderRtl.checkForUpdates'));

  // 1. Automatic check runs once per process, notifies on newer stable, and persists dismissal when user closes notification (undefined).
  let fetchCalls = 0;
  const mockNewer = (ver) => async () => {
    fetchCalls++;
    return mockResponse({ status: 200, headers: { etag: `"e-${ver}"` }, json: marketplacePayload([{ version: ver, properties: [] }]) });
  };
  nextChoice = undefined; // Dismissed without clicking an action
  await api.checkForUpdates({ manual: false, fetchImpl: mockNewer('0.3.1') });
  assert.equal(fetchCalls, 1);
  assert.equal(infoMessages.length, 1);
  assert.match(infoMessages[0].msg, /0\.3\.1/);
  assert.equal(globalStateMap.get('lastDismissedUpdateVersion'), '0.3.1');

  // Calling automatic check a second time in the same process does NOT fetch again.
  await api.checkForUpdates({ manual: false, fetchImpl: mockNewer('0.3.1') });
  assert.equal(fetchCalls, 1);

  // 2. Selecting "Update" opens VS Code's native extension view (never force-installs).
  nextChoice = (buttons) => buttons[0];
  await api.checkForUpdates({ manual: true, fetchImpl: mockNewer('0.4.0') });
  assert.ok(executed.some(([cmd, arg]) => cmd === 'extension.open' && arg === EXTENSION_ID));

  // 3. Selecting "Disable update checks" persists checkForUpdates=false globally.
  nextChoice = (buttons) => buttons[3];
  await api.checkForUpdates({ manual: true, fetchImpl: mockNewer('0.4.0') });
  assert.equal(configValues.get('checkForUpdates'), false);
  assert.deepEqual(configTargets.at(-1), { key: 'checkForUpdates', value: false, target: vscodeMock.ConfigurationTarget.Global });

  // 4. Manual check still works even when automatic checks are disabled, and reports up-to-date or offline error.
  const infoBefore = infoMessages.length;
  await api.checkForUpdates({ manual: true, fetchImpl: mockNewer('0.3.0') });
  assert.equal(infoMessages.length, infoBefore + 1);
  assert.match(infoMessages.at(-1).msg, /up to date/i);

  const warnBefore = warnMessages.length;
  await api.checkForUpdates({ manual: true, fetchImpl: async () => { throw new Error('offline'); } });
  assert.equal(warnMessages.length, warnBefore + 1);
  assert.match(warnMessages.at(-1), /Could not check for updates/i);
});
