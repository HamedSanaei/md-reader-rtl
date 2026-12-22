'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { APPEARANCES, MODES } = require('../../src/policy');
const { FONT_SIZE, MAX_FONT, MIN_FONT, readerSettings } = require('../../src/settings');

const MAX_SAVED_MODES = 200;

function defaults() {
  return {
    appearance: 'auto',
    fontSize: FONT_SIZE,
    fontFamily: '',
    codeFontFamily: '',
    lineHeight: 1.85,
    documentWidth: 940,
    modes: {},
  };
}

function sanitizeStored(raw) {
  const base = defaults();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;
  const normalized = readerSettings({
    appearance: APPEARANCES.includes(raw.appearance) ? raw.appearance : 'auto',
    fontSize: raw.fontSize,
    fontFamily: raw.fontFamily,
    codeFontFamily: raw.codeFontFamily,
    lineHeight: raw.lineHeight,
    documentWidth: raw.documentWidth,
  }, 'auto', FONT_SIZE);
  const modes = {};
  if (raw.modes && typeof raw.modes === 'object' && !Array.isArray(raw.modes)) {
    const entries = Object.entries(raw.modes)
      .filter(([key, value]) => typeof key === 'string' && key.length > 0 && key.length <= 4096 && MODES.includes(value))
      .slice(-MAX_SAVED_MODES);
    for (const [key, value] of entries) modes[key] = value;
  }
  return {
    appearance: normalized.appearance,
    fontSize: normalized.fontSize,
    fontFamily: normalized.fontFamily,
    codeFontFamily: normalized.codeFontFamily,
    lineHeight: normalized.lineHeight,
    documentWidth: normalized.documentWidth,
    modes,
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
}

module.exports = { DesktopConfigStore, sanitizeStored };
