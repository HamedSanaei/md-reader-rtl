'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { APPEARANCES, MODES } = require('../../src/policy');
const { FONT_SIZE, MAX_FONT, MIN_FONT, readerSettings, validPreference, defaults: preferenceDefaults } = require('../../src/settings');
const { isTrustedReleaseUrl, parseStableVersion } = require('../../src/updates');

const MAX_SAVED_MODES = 200;

function defaults() {
  return {
    ...preferenceDefaults,
    modes: {},
    lastDismissedUpdateVersion: null,
    updateCache: null,
  };
}

function sanitizeUpdateCache(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const parsed = parseStableVersion(raw.latestVersion);
  const etag = typeof raw.etag === 'string' && raw.etag.length > 0 && raw.etag.length <= 256 ? raw.etag : null;
  if (!parsed && !etag) return null;
  return {
    etag,
    latestVersion: parsed ? parsed.version : null,
    downloadUrl: isTrustedReleaseUrl(raw.downloadUrl) ? raw.downloadUrl : null,
    releaseNotesUrl: isTrustedReleaseUrl(raw.releaseNotesUrl) ? raw.releaseNotesUrl : null,
    packageKind: ['windows-installer', 'linux-deb', 'linux-pacman', 'release-page'].includes(raw.packageKind) ? raw.packageKind : null,
    assetName: typeof raw.assetName === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(raw.assetName) ? raw.assetName : null,
  };
}

function sanitizeStored(raw) {
  const base = defaults();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const normalized = readerSettings(raw, 'auto', FONT_SIZE);
  for (const key of Object.keys(preferenceDefaults)) {
    if (validPreference(key, raw[key])) base[key] = raw[key];
  }
  // Match previous clamping and font-name sanitization without replacing legacy selectors.
  for (const key of ['fontSize', 'codeFontFamily', 'lineHeight', 'documentWidth']) base[key] = normalized[key];
  base.fontFamily = normalized.customFontFamily;
  const modes = {};
  if (raw.modes && typeof raw.modes === 'object' && !Array.isArray(raw.modes)) {
    const entries = Object.entries(raw.modes)
      .filter(([key, value]) => typeof key === 'string' && key.length > 0 && key.length <= 4096 && MODES.includes(value))
      .slice(-MAX_SAVED_MODES);
    for (const [key, value] of entries) modes[key] = value;
  }
  const dismissed = parseStableVersion(raw.lastDismissedUpdateVersion)?.version || null;
  const updateCache = sanitizeUpdateCache(raw.updateCache);
  return {
    ...base,
    modes,
    lastDismissedUpdateVersion: dismissed,
    updateCache,
  };
}

class DesktopConfigStore {
  constructor(userDataDir) {
    this.filePath = path.join(userDataDir, 'settings.json');
    this.data = this.load();
  }

  load() {
    try {
      const text = fs.readFileSync(this.filePath, 'utf8');
      return sanitizeStored(JSON.parse(text));
    } catch {
      return defaults();
    }
  }

  save() {
    const dir = path.dirname(this.filePath);
    const temp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(this.data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(temp, this.filePath);
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch {}
      throw error;
    }
  }

  settingsFor(filePath) {
    const savedMode = filePath ? this.data.modes[filePath] : 'auto';
    return readerSettings(this.data, savedMode, this.data.fontSize);
  }

  setPreferences(values) {
    for (const [key, value] of Object.entries(values)) {
      if (validPreference(key, value)) this.data[key] = value;
    }
    this.save();
  }

  setMode(filePath, mode) {
    if (!filePath || !MODES.includes(mode)) return;
    delete this.data.modes[filePath];
    this.data.modes[filePath] = mode;
    const keys = Object.keys(this.data.modes);
    while (keys.length > MAX_SAVED_MODES) {
      delete this.data.modes[keys.shift()];
    }
    this.save();
  }

  setFontSize(size) {
    if (!Number.isFinite(size)) return;
    this.data.fontSize = Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(size)));
    this.save();
  }

  setAppearance(appearance) {
    if (!APPEARANCES.includes(appearance)) return;
    this.data.appearance = appearance;
    this.save();
  }

  setDismissedUpdateVersion(version) {
    const parsed = parseStableVersion(version);
    this.data.lastDismissedUpdateVersion = parsed ? parsed.version : null;
    this.save();
  }

  setUpdateCache(cache) {
    this.data.updateCache = sanitizeUpdateCache(cache);
    this.save();
  }
}

module.exports = { DesktopConfigStore, sanitizeStored };
