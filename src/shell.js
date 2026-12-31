'use strict';
const { languages, localization } = require('./i18n');

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);

function shell({ css, katexCss, js, navigation, diagrams, editor, nonce, csp, host = 'vscode', ui = localization('en') }) {
  const desktop = host === 'desktop';
  const text = (key) => `<span data-text="${key}">${escape(ui.t(key))}</span>`;
  const option = (value, key) => `<option value="${value}" data-text="${key}">${escape(ui.t(key))}</option>`;
  const field = (description, control) => `<label>${text(description)}${control}</label>`;
  const select = (key, name, options) => field(name,
    `<select data-preference="${key}">${options.map(([value, label]) => option(value, label)).join('')}</select>`);
  const number = (key, name, min, max, step) => field(name,
    `<input type="number" min="${min}" max="${max}" step="${step}" data-preference="${key}" dir="ltr">`);
  const input = (key, name) => field(name,
    `<input type="text" maxlength="250" data-preference="${key}" dir="auto">`);
  const section = (key, controls, reset) => `<fieldset><legend>${text(key)}</legend>${controls}
    ${reset ? `<button type="button" data-reset="${reset}">${text('reset')}</button>` : ''}</fieldset>`;
  const script = (uri) => uri ? `<script type="module" nonce="${escape(nonce)}" src="${escape(uri)}"></script>` : '';
  const style = (uri) => uri ? `<link rel="stylesheet" href="${escape(uri)}">` : '';
  const openButton = desktop ? `    <button id="open-file" type="button" title="${escape(ui.t('openHint'))}" data-title="openHint">${text('open')}</button>\n` : '';
  const savePdfButton = desktop ? `    <button id="save-pdf" type="button" title="${escape(ui.t('savePdfHint'))}" data-title="savePdfHint">${text('savePdf')}</button>\n` : '';
  const autoLabel = desktop ? 'systemTheme' : 'editorTheme';
  const emptyState = desktop ? `  <section id="empty-state" aria-label="${escape(ui.t('emptyTitle'))}" data-label="emptyTitle" hidden>
    <div class="empty-card">
      <h1>Md Reader RTL</h1>
      <p>${text('emptyDescription')}</p>
      <button id="empty-open" type="button">${text('openFile')}</button>
    </div>
  </section>\n` : '';
  const updateBanner = desktop ? `<section id="update-banner" class="update-banner" role="region" aria-label="${escape(ui.t('updateBannerLabel'))}" data-label="updateBannerLabel" hidden>
  <div class="update-banner-text">
    <span id="update-message" role="status" aria-live="polite"></span>
    <small id="update-hint" hidden></small>
  </div>
  <div class="update-banner-actions">
    <button type="button" data-update-action="open">${text('updateDownload')}</button>
    <button type="button" data-update-action="notes">${text('updateReleaseNotes')}</button>
    <button type="button" data-update-action="later">${text('updateLater')}</button>
    <button type="button" data-update-action="disable">${text('updateDisable')}</button>
    <button type="button" data-update-action="dismiss" aria-label="${escape(ui.t('updateDismiss'))}" data-label="updateDismiss">×</button>
  </div>
</section>\n` : '';
  const generalControls = [
    ...(desktop ? [] : [field('openByDefault', '<input type="checkbox" data-preference="openByDefault">')]),
    field('checkForUpdates', '<input type="checkbox" data-preference="checkForUpdates">'),
  ].join('');
  return `<!doctype html>
<html lang="${ui.locale}" dir="${ui.dir}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escape(csp)}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Md Reader RTL</title>
${style(katexCss)}
${style(css)}
${script(navigation)}
${script(diagrams)}
${script(js)}
</head>
<body data-editor-module="${escape(editor)}">
<header id="toolbar">
  <div class="toolbar-row">
${openButton}    <button id="outline-toggle" type="button" aria-expanded="false" aria-controls="outline">${text('outline')}</button>
    <button id="search-toggle" type="button" aria-expanded="false" aria-controls="reader-search">${text('find')}</button>
    <div class="group" role="group" aria-label="${escape(ui.t('direction'))}" data-label="direction">
      <button type="button" data-mode="auto" aria-pressed="true" aria-label="${escape(ui.t('autoDirection'))}" data-label="autoDirection">${text('auto')}</button>
      <button type="button" data-mode="rtl" aria-pressed="false" aria-label="${escape(ui.t('rtlDirection'))}" data-label="rtlDirection">${text('rtl')}</button>
      <button type="button" data-mode="ltr" aria-pressed="false" aria-label="${escape(ui.t('ltrDirection'))}" data-label="ltrDirection">${text('ltr')}</button>
    </div>
    <div class="group font-controls" role="group" aria-label="${escape(ui.t('fontSize'))}" data-label="fontSize">
      <button id="fontDown" type="button" aria-label="${escape(ui.t('smaller'))}" data-label="smaller">A−</button>
      <output id="fontValue" aria-label="${escape(ui.t('fontSize'))}" data-label="fontSize">17</output>
      <button id="fontUp" type="button" aria-label="${escape(ui.t('larger'))}" data-label="larger">A+</button>
    </div>
    <select id="appearance" aria-label="${escape(ui.t('appearance'))}" data-label="appearance">
      ${option('auto', autoLabel)}
      <option value="light" data-text="light">${escape(ui.t('light'))}</option>
      <option value="dark" data-text="dark">${escape(ui.t('dark'))}</option>
    </select>
    <button id="files-toggle" type="button" aria-expanded="false" aria-controls="files-panel">${text('files')}</button>
    <div class="spacer"></div>
    <button id="settings-open" type="button" aria-haspopup="dialog">${text('settings')}</button>
    <button id="copy" type="button">${text('copy')}</button>
    <button id="print" type="button" title="${escape(ui.t('printHint'))}" data-title="printHint">${text('print')}</button>
${savePdfButton}    <div class="group" role="group" aria-label="${escape(ui.t('editorMode'))}" data-label="editorMode">
      <button id="read-mode" type="button" data-edit-mode="reader" aria-pressed="true">${text('editorReader')}</button>
      <button id="edit" type="button"${desktop ? ' data-edit-mode="raw" aria-pressed="false"' : ''}>${text(desktop ? 'editorRaw' : 'editSource')}</button>
      <button id="visual-mode" type="button" data-edit-mode="visual" aria-pressed="false">${text('editorVisual')}</button>
    </div>
  </div>
  <form id="reader-search" role="search" aria-label="${escape(ui.t('findDocument'))}" data-label="findDocument" hidden>
    <input id="search-input" type="search" aria-label="${escape(ui.t('findDocument'))}" data-label="findDocument" placeholder="${escape(ui.t('findDocument'))}" data-placeholder="findDocument" autocomplete="off" dir="auto">
    <span id="search-count" role="status" aria-atomic="true"></span>
    <button id="search-prev" type="button" aria-label="${escape(ui.t('previousMatch'))}" data-label="previousMatch" title="${escape(ui.t('previousMatch'))}" data-title="previousMatch">↑</button>
    <button id="search-next" type="button" aria-label="${escape(ui.t('nextMatch'))}" data-label="nextMatch" title="${escape(ui.t('nextMatch'))}" data-title="nextMatch">↓</button>
    <button id="search-close" type="button" aria-label="${escape(ui.t('closeSearch'))}" data-label="closeSearch">×</button>
  </form>
</header>
<p id="reader-status" class="screen-reader-only" role="status"></p>
<div id="zoom-indicator" role="status" aria-live="polite" aria-atomic="true" aria-label="${escape(ui.t('zoomLevel'))}" data-label="zoomLevel" hidden></div>
${updateBanner}${desktop ? '' : `<section id="editor-recovery" class="editor-actions" hidden>
  <span role="status" data-text="editorRecovered">${escape(ui.t('editorRecovered'))}</span>
  <button type="button" data-recover="open">${text('editorOpenRecovered')}</button>
  <button type="button" data-recover="copy">${text('editorCopyRecovered')}</button>
  <button type="button" data-recover="discard">${text('editorDiscardRecovered')}</button>
</section>`}
<div id="reader-layout">
  <nav id="outline" aria-label="${escape(ui.t('outlineAria'))}" data-label="outlineAria" hidden>
    <div class="outline-header">
      <strong id="sidebar-heading">${text('onPage')}</strong>
      <button id="outline-close" type="button" aria-label="${escape(ui.t('closeOutline'))}" data-label="closeOutline">×</button>
    </div>
    <div id="files-panel" hidden>
      <div class="tree-controls">
        <button id="files-back" type="button" aria-label="${escape(ui.t('back'))}" data-label="back" disabled>‹</button>
        <button id="files-forward" type="button" aria-label="${escape(ui.t('forward'))}" data-label="forward" disabled>›</button>
        <button id="files-refresh" type="button" title="${escape(ui.t('refresh'))}" data-title="refresh" data-label="refresh" aria-label="${escape(ui.t('refresh'))}">↻</button>
      </div>
      ${select('fileNavigation', 'treeMode', [['linked', 'linked'], ['folder', 'folder']])}
      <button id="files-locate" type="button" hidden>${text('locate')}</button>
      ${desktop ? `<button id="files-choose" type="button" hidden>${text('openFolder')}</button>` : ''}
      <div id="files-breadcrumb" role="navigation" dir="ltr" aria-label="${escape(ui.t('breadcrumb'))}" data-label="breadcrumb"></div>
      <div id="files-list" aria-live="polite"></div>
    </div>
    <div id="outline-list"></div>
  </nav>
${emptyState}  <section id="editor-pane" hidden></section>
  <main id="content" aria-label="${escape(ui.t('document'))}" data-label="document" tabindex="-1"></main>
</div>
<dialog id="reader-settings" aria-labelledby="settings-heading">
  <div class="settings-header"><h2 id="settings-heading">${text('settings')}</h2><button id="settings-close" type="button" data-label="closeSettings" aria-label="${escape(ui.t('closeSettings'))}">×</button></div>
  ${section('general', generalControls, 'general')}
  ${section('appearance', select('appearance', 'appearance', [['auto', autoLabel], ['light', 'light'], ['dark', 'dark']]), 'appearance')}
  ${section('typography', [
    select('fontPreset', 'fontPreset', [['vazirmatn', 'vazirmatn'], ['dastkhat', 'dastkhat'], ['kalameh', 'kalameh'], ['iranyekan', 'iranyekan'], ['system', 'systemFont'], ['custom', 'customFont']]),
    input('fontFamily', 'customName'), input('codeFontFamily', 'codeFont'),
    number('fontSize', 'fontSize', 12, 32, 1), number('lineHeight', 'lineHeight', 1.2, 2.8, 0.05),
    `<p id="font-preview" aria-label="${escape(ui.t('fontPreview'))}" data-label="fontPreview" dir="auto">خواندن فارسی · العَرَبِيَّة · Reading ۱۲۳ 123</p>
     <p id="font-status" role="status"></p>`,
  ].join(''), 'typography')}
  ${section('layout', [
    select('widthMode', 'width', [['default', 'widthDefault'], ['full', 'widthFull'], ['percentage', 'widthPercentage'], ['fixed', 'widthLegacy']]),
    number('widthPercent', 'widthValue', 10, 100, 1),
    field('widthValue', '<input type="range" min="10" max="100" step="1" data-preference="widthPercent" dir="ltr">'),
    number('documentWidth', 'pixels', 360, 1800, 1),
  ].join(''), 'layout')}
  ${section('language', field('language', `<select data-preference="language">${option('auto', 'auto')}${Object.entries(languages).map(([locale, entry]) => `<option value="${locale}" lang="${locale}" dir="${entry.dir}"${entry.preview ? ` data-preview-name="${escape(entry.name)}"` : ''}>${escape(entry.name)}${entry.preview ? ` (${escape(ui.t('previewLanguage'))})` : ''}</option>`).join('')}</select>`), 'language')}
  ${section('navigation', select('fileNavigation', 'treeMode', [['linked', 'linked'], ['folder', 'folder']]), 'fileNavigation')}
</dialog>
</body>
</html>`;
}

module.exports = { shell };
