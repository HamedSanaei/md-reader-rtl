'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { languages, localization, resolveLocale } = require('../src/i18n');
const { readerSettings, typography, validPreference } = require('../src/settings');
const { shell } = require('../src/shell');
const { sanitizeStored } = require('../desktop/lib/config');

test('widths resolve relative to the pane and preserve the legacy pixel setting', () => {
  assert.equal(readerSettings({}).widthCss, '940px');
  assert.equal(readerSettings({ documentWidth: 740 }).widthCss, '740px');
  assert.equal(readerSettings({ documentWidth: 740, widthMode: 'default' }).widthCss, '940px');
  assert.equal(readerSettings({ documentWidth: 740, widthMode: 'full' }).widthCss, '100%');
  assert.equal(readerSettings({ widthMode: 'percentage', widthPercent: 70 }).widthCss, '70%');
  assert.equal(readerSettings({ widthMode: 'percentage', widthPercent: NaN }).widthCss, '80%');
  assert.equal(readerSettings({ widthMode: 'percentage', widthPercent: 9 }).widthCss, '80%');
  assert.equal(validPreference('constructor', 'auto'), false);
});

test('legacy typography persists, preset switching preserves custom choice and export uses licensed fonts', () => {
  const stored = sanitizeStored({ fontFamily: 'Tahoma', documentWidth: 825, modes: { doc: 'rtl' } });
  assert.equal(stored.fontPreset, 'legacy');
  assert.equal(stored.widthMode, 'legacy');
  assert.equal(readerSettings(stored).fontFamily, 'Tahoma');
  assert.equal(readerSettings(stored).widthCss, '825px');
  assert.equal(stored.modes.doc, 'rtl');
  const changed = readerSettings({ ...stored, fontPreset: 'iranyekan', widthMode: 'full' });
  assert.match(changed.fontFamily, /IRANYekan/);
  assert.equal(changed.customFontFamily, 'Tahoma');
  assert.doesNotMatch(typography(changed, true), /IRANYekan|document-width/);
  assert.match(typography(readerSettings({ fontPreset: 'dastkhat' }), true), /Dastkhat, Vazirmatn/);
  assert.equal(validPreference('fontFamily', 'url(https://example.invalid)'), false);
});

test('locale catalogs preserve interpolation and editor labels have a localized or English value', () => {
  const english = localization('en').messages;
  for (const [locale, { dir }] of Object.entries(languages)) {
    const catalog = JSON.parse(fs.readFileSync(path.join(__dirname, '../src/locales', locale + '.json'), 'utf8'));
    const expected = Object.keys(english).filter((key) => !languages[locale].preview || !key.startsWith('editor') || key === 'editorTheme');
    assert.deepEqual(Object.keys(catalog).sort(), expected.sort(), locale);
    for (const [key, value] of Object.entries(catalog)) {
      assert.equal(typeof value, 'string', locale + ' ' + key);
      assert.notEqual(value.trim(), '', locale + ' ' + key);
      assert.deepEqual(value.match(/\{\w+\}/g)?.sort(), english[key].match(/\{\w+\}/g)?.sort(), locale + ' ' + key);
    }
    const native = require(locale === 'en' ? '../package.nls.json' : '../package.nls.' + locale.toLowerCase() + '.json');
    for (const [key, value] of Object.entries(native)) assert.equal(value, catalog[key], locale + ' ' + key);
    const ui = localization(locale);
    assert.deepEqual(Object.keys(ui.messages).sort(), Object.keys(english).sort(), locale);
    assert.equal(ui.dir, dir);
    assert.ok(shell({ ui }).includes('<html lang="' + locale + '" dir="' + dir + '">'));
  }
  assert.equal(resolveLocale('FA_ir'), 'fa');
  assert.equal(resolveLocale('ar-EG'), 'ar');
  assert.equal(resolveLocale('sd-PK'), 'sd-Arab');
  assert.equal(resolveLocale('sd-Deva-IN'), 'en');
  assert.equal(resolveLocale('ug-CN'), 'ug-Arab');
  assert.equal(resolveLocale('ks-Arab-IN'), 'ks-Arab');
  assert.equal(resolveLocale('dv-MV'), 'dv');
  assert.equal(resolveLocale('ckb-IQ'), 'ckb');
  assert.equal(resolveLocale('he-IL'), 'en');
  assert.equal(resolveLocale('../../package'), 'en');
  assert.equal(localization('auto', 'fa-IR').locale, 'fa');
  assert.equal(localization('en', 'fa-IR').locale, 'en');
  for (const match of JSON.stringify(require('../package.json').contributes).matchAll(/%([A-Za-z]+)%/g)) {
    assert.ok(require('../package.nls.json')[match[1]], match[1]);
  }
});
